import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server as SocketIOServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import announcementsRouter from './routes/announcements.js';
import authRouter from './routes/auth.js';
import chatRouter, { createChatMessage, getRecentMessages, getUserChatState } from './routes/chat.js';
import moderationRouter from './routes/moderation.js';
import learningRouter from './routes/learning.js';
import eventsRouter from './routes/events.js';
import timetableRouter from './routes/timetable.js';
import initDb from './config/initDb.js';
import pool from './config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();
const PORT = process.env.PORT || 5000;
const httpServer = createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: '*',
  },
});
app.locals.io = io;

app.use(cors());
app.use(express.json());

app.use('/api/announcements', announcementsRouter);
app.use('/api/auth', authRouter);
app.use('/api/chat', chatRouter);
app.use('/api/moderation', moderationRouter);
app.use('/api/learning', learningRouter);
app.use('/api/events', eventsRouter);
app.use('/api/timetable', timetableRouter);

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) {
    return next(new Error('Unauthorized'));
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'change-this-dev-jwt-secret');
    socket.user = decoded.user;
    return next();
  } catch {
    return next(new Error('Unauthorized'));
  }
});

io.on('connection', async (socket) => {
  const access = await getUserChatState(socket.user.id);
  if (!access.allowed) {
    socket.emit('chat:error', { msg: access.reason });
    socket.disconnect();
    return;
  }

  try {
    const messages = await getRecentMessages();
    socket.emit('chat:init', messages);
  } catch {
    socket.emit('chat:init', []);
  }

  socket.on('chat:send', async (payload) => {
    try {
      const state = await getUserChatState(socket.user.id);
      if (!state.allowed) {
        socket.emit('chat:error', { msg: state.reason });
        return;
      }

      const message = await createChatMessage({
        userId: socket.user.id,
        text: payload?.text,
        imageData: payload?.imageData,
      });

      if (!message) {
        return;
      }

      io.emit('chat:new-message', message);
    } catch {
      socket.emit('chat:error', { msg: 'Failed to send message' });
    }
  });

  socket.on('chat:clear', async () => {
    if (socket.user.role !== 'owner') {
      socket.emit('chat:error', { msg: 'Not allowed' });
      return;
    }

    try {
      await pool.query('DELETE FROM chat_messages');
      io.emit('chat:cleared');
    } catch {
      socket.emit('chat:error', { msg: 'Failed to clear chat' });
    }
  });
});

const start = async () => {
  await initDb();
  httpServer.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
};

start().catch((error) => {
  console.error('Failed to start server', error);
  process.exit(1);
});
