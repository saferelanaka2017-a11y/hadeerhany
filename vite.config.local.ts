import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig, Plugin} from 'vite';

interface ClassroomPeer {
  peerId: string;
  name: string;
  role: 'teacher' | 'student';
  mediaState: {cam: boolean; mic: boolean; screen: boolean};
  res: any;
}

interface ClassroomStroke {
  id: string;
  points: Array<{x: number; y: number}>;
  color: string;
  width: number;
  tool: 'pen' | 'eraser';
}

interface ClassroomFlashcard {
  id: string;
  letter: string;
  word: string;
  emoji: string;
  tip: string;
}

interface ClassroomMessage {
  id: string;
  sender: string;
  role: 'teacher' | 'student';
  text: string;
  time: string;
}

interface ClassroomRoom {
  peers: Map<string, ClassroomPeer>;
  strokes: ClassroomStroke[];
  activeCard: ClassroomFlashcard | null;
  teacherFocus: 'video' | 'board' | 'cards';
  starsCount: number;
  messages: ClassroomMessage[];
}

function readJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: any) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function liveClassroomPlugin(): Plugin {
  const rooms = new Map<string, ClassroomRoom>();

  const getOrCreateRoom = (roomId: string): ClassroomRoom => {
    let room = rooms.get(roomId);
    if (!room) {
      room = {
        peers: new Map(),
        strokes: [],
        activeCard: {
          id: 'card-ra',
          letter: 'ر',
          word: 'رُمّان',
          emoji: '🔴',
          tip: 'نرفع طرف اللسان لفوق ونقول: ر .. رمان',
        },
        teacherFocus: 'video',
        starsCount: 0,
        messages: [],
      };
      rooms.set(roomId, room);
    }
    return room;
  };

  const sendSse = (res: any, event: string, data: any) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // ignore closed socket
    }
  };

  const broadcastToRoom = (
    room: ClassroomRoom,
    event: string,
    data: any,
    excludePeerId?: string
  ) => {
    for (const [id, peer] of room.peers.entries()) {
      if (excludePeerId && id === excludePeerId) continue;
      sendSse(peer.res, event, data);
    }
  };

  const serializePeers = (room: ClassroomRoom) =>
    Array.from(room.peers.values()).map((p) => ({
      peerId: p.peerId,
      name: p.name,
      role: p.role,
      mediaState: p.mediaState,
    }));

  const handleClassroomRequest = async (req: any, res: any, next: any) => {
    if (!req.url || !req.url.startsWith('/api/classroom')) {
      return next();
    }

    const urlObj = new URL(req.url, 'http://localhost:3000');
    const pathname = urlObj.pathname;

    // 1. SSE Event Stream: /api/classroom/events
    if (req.method === 'GET' && pathname === '/api/classroom/events') {
      const roomId = (urlObj.searchParams.get('room') || 'HADEER-1').trim().toUpperCase();
      const peerId = (urlObj.searchParams.get('peerId') || '').trim();
      const name = (urlObj.searchParams.get('name') || 'مشارك').trim();
      const role = urlObj.searchParams.get('role') === 'teacher' ? 'teacher' : 'student';

      if (!peerId) {
        res.statusCode = 400;
        res.end('Missing peerId');
        return;
      }

      const room = getOrCreateRoom(roomId);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });

      const peerObj: ClassroomPeer = {
        peerId,
        name,
        role,
        mediaState: {cam: true, mic: true, screen: false},
        res,
      };
      room.peers.set(peerId, peerObj);

      // Send authoritative initial room state
      sendSse(res, 'init', {
        roomId,
        peers: serializePeers(room),
        strokes: room.strokes,
        activeCard: room.activeCard,
        teacherFocus: room.teacherFocus,
        starsCount: room.starsCount,
        messages: room.messages,
      });

      // Notify existing peers
      broadcastToRoom(
        room,
        'peer-joined',
        {
          peer: {
            peerId: peerObj.peerId,
            name: peerObj.name,
            role: peerObj.role,
            mediaState: peerObj.mediaState,
          },
        },
        peerId
      );

      const heartbeat = setInterval(() => {
        try {
          res.write(': heartbeat\n\n');
        } catch {
          clearInterval(heartbeat);
        }
      }, 15000);

      req.on('close', () => {
        clearInterval(heartbeat);
        room.peers.delete(peerId);
        broadcastToRoom(room, 'peer-left', {peerId});
        if (room.peers.size === 0 && room.strokes.length === 0 && room.messages.length === 0) {
          rooms.delete(roomId);
        }
      });
      return;
    }

    // 2. WebRTC Signaling Relay: /api/classroom/signal
    if (req.method === 'POST' && pathname === '/api/classroom/signal') {
      try {
        const body = await readJsonBody(req);
        const roomId = String(body.room || 'HADEER-1').trim().toUpperCase();
        const room = rooms.get(roomId);
        if (!room) {
          res.statusCode = 404;
          res.end(JSON.stringify({error: 'Room not found'}));
          return;
        }
        const {fromPeerId, toPeerId, type, payload} = body;
        if (toPeerId && room.peers.has(toPeerId)) {
          sendSse(room.peers.get(toPeerId)!.res, 'signal', {
            fromPeerId,
            type,
            payload,
          });
        } else {
          broadcastToRoom(
            room,
            'signal',
            {fromPeerId, type, payload},
            fromPeerId
          );
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ok: true}));
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({error: 'Invalid signal payload'}));
      }
      return;
    }

    // 3. Authoritative Room Actions (Whiteboard, Flashcards, Stars, Chat, Media State)
    if (req.method === 'POST' && pathname === '/api/classroom/action') {
      try {
        const body = await readJsonBody(req);
        const roomId = String(body.room || 'HADEER-1').trim().toUpperCase();
        const room = getOrCreateRoom(roomId);
        const {peerId, action, payload} = body;

        if (action === 'stroke' && payload) {
          const exists = room.strokes.some((s) => s.id === payload.id);
          if (!exists) {
            room.strokes.push(payload);
            if (room.strokes.length > 250) {
              room.strokes = room.strokes.slice(-250);
            }
            if (room.teacherFocus !== 'board') {
              room.teacherFocus = 'board';
              broadcastToRoom(room, 'teacher:focus', {focus: 'board'});
            }
            broadcastToRoom(room, 'board:stroke', payload, peerId);
          }
        } else if (action === 'clear-board') {
          room.strokes = [];
          broadcastToRoom(room, 'board:clear', {}, peerId);
        } else if (action === 'set-flashcard') {
          room.activeCard = payload || null;
          if (room.teacherFocus !== 'cards') {
            room.teacherFocus = 'cards';
            broadcastToRoom(room, 'teacher:focus', {focus: 'cards'});
          }
          broadcastToRoom(room, 'card:update', room.activeCard, peerId);
        } else if (action === 'set-focus' && payload?.focus) {
          const nextFocus =
            payload.focus === 'board' || payload.focus === 'cards' ? payload.focus : 'video';
          room.teacherFocus = nextFocus;
          broadcastToRoom(room, 'teacher:focus', {focus: nextFocus}, peerId);
        } else if (action === 'send-star') {
          room.starsCount += 1;
          broadcastToRoom(room, 'reward:star', {
            starsCount: room.starsCount,
            fromName: payload?.fromName || 'الأخصائية هدير',
          });
        } else if (action === 'chat' && payload?.text) {
          const msg: ClassroomMessage = {
            id: payload.id || `msg-${Date.now()}`,
            sender: payload.sender || 'مشارك',
            role: payload.role === 'teacher' ? 'teacher' : 'student',
            text: String(payload.text).slice(0, 400),
            time: new Date().toLocaleTimeString('ar-EG', {
              hour: '2-digit',
              minute: '2-digit',
            }),
          };
          if (!room.messages.some((m) => m.id === msg.id)) {
            room.messages.push(msg);
            if (room.messages.length > 80) {
              room.messages = room.messages.slice(-80);
            }
            broadcastToRoom(room, 'chat:message', msg);
          }
        } else if (action === 'media-state' && peerId && room.peers.has(peerId)) {
          const p = room.peers.get(peerId)!;
          p.mediaState = {
            cam: !!payload?.cam,
            mic: !!payload?.mic,
            screen: !!payload?.screen,
          };
          broadcastToRoom(
            room,
            'peer:media',
            {peerId, mediaState: p.mediaState},
            peerId
          );
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ok: true, starsCount: room.starsCount}));
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({error: 'Invalid action payload'}));
      }
      return;
    }

    return next();
  };

  return {
    name: 'live-classroom-realtime-middleware',
    configureServer(server) {
      server.middlewares.use(handleClassroomRequest);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleClassroomRequest);
    },
  };
}

function arabicTtsPlugin(): Plugin {
  const handleTtsRequest = async (req: any, res: any, next: any) => {
    if (!req.url || !req.url.startsWith('/api/tts')) {
      return next();
    }
    try {
      const urlObj = new URL(req.url, 'http://localhost:3000');
      const q = (urlObj.searchParams.get('q') || '').trim();
      const tl = urlObj.searchParams.get('tl') || 'ar';
      if (!q) {
        res.statusCode = 400;
        res.end('Missing q parameter');
        return;
      }

      const googleTtsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(
        tl
      )}&client=gtx&q=${encodeURIComponent(q)}`;

      const response = await fetch(googleTtsUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.8',
        },
      });

      if (!response.ok) {
        res.statusCode = response.status;
        res.end(`TTS upstream error: ${response.status}`);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(buffer);
    } catch (err) {
      res.statusCode = 500;
      res.end('TTS internal error');
    }
  };

  return {
    name: 'arabic-tts-middleware',
    configureServer(server) {
      server.middlewares.use(handleTtsRequest);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleTtsRequest);
    },
  };
}

function mediaUploadPlugin(): Plugin {
  const mediaDir = path.resolve(import.meta.dirname, '.hadeer_media');
  if (!fs.existsSync(mediaDir)) {
    fs.mkdirSync(mediaDir, {recursive: true});
  }

  const MIME_TO_EXT: Record<string, string> = {
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'video/x-m4v': '.m4v',
    'video/ogg': '.ogv',
    'video/3gpp': '.3gp',
    'video/x-matroska': '.mkv',
    'video/x-msvideo': '.avi',
    'video/mpeg': '.mpeg',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };

  const EXT_TO_MIME: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.m4v': 'video/mp4',
    '.ogv': 'video/ogg',
    '.3gp': 'video/3gpp',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mpeg': 'video/mpeg',
    '.mpg': 'video/mpeg',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };

  const handleMediaRequest = async (req: any, res: any, next: any) => {
    if (!req.url || !req.url.startsWith('/api/media')) {
      return next();
    }

    const urlObj = new URL(req.url, 'http://localhost:3000');
    const pathname = urlObj.pathname;

    // 1. GET/POST /api/media/shared-content - persist reels & portfolio lists across Admin & Public sessions
    const sharedContentPath = path.join(mediaDir, 'shared-content.json');
    if (pathname === '/api/media/shared-content') {
      if (req.method === 'GET') {
        try {
          if (fs.existsSync(sharedContentPath)) {
            const raw = fs.readFileSync(sharedContentPath, 'utf-8');
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(raw || '{}');
            return;
          }
        } catch {
          // ignore read error
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end('{}');
        return;
      }

      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          let current: any = {};
          if (fs.existsSync(sharedContentPath)) {
            try {
              current = JSON.parse(fs.readFileSync(sharedContentPath, 'utf-8') || '{}');
            } catch {
              current = {};
            }
          }
          if (Array.isArray(body.reels)) current.reels = body.reels;
          if (Array.isArray(body.portfolioItems)) current.portfolioItems = body.portfolioItems;
          if (Array.isArray(body.posts)) current.posts = body.posts;
          if (body.scheduleConfig && typeof body.scheduleConfig === 'object') {
            current.scheduleConfig = body.scheduleConfig;
          }
          if (Array.isArray(body.bookings)) {
            current.bookings = body.bookings;
          }
          fs.writeFileSync(sharedContentPath, JSON.stringify(current));
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ok: true}));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({error: 'Invalid shared content'}));
        }
        return;
      }
    }

    // 2. POST /api/media/upload - stream binary body directly to disk (handles large mobile videos cleanly)
    if (req.method === 'POST' && pathname === '/api/media/upload') {
      try {
        const contentType = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        const rawFilename = decodeURIComponent(String(req.headers['x-file-name'] || ''));
        const origExt = path.extname(rawFilename).toLowerCase();
        const ext = EXT_TO_MIME[origExt]
          ? origExt
          : MIME_TO_EXT[contentType] || (contentType.startsWith('video/') ? '.mp4' : '.bin');
        const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
        const safeName = `${id}${ext}`;
        const destPath = path.join(mediaDir, safeName);

        const chunks: Buffer[] = [];
        let totalSize = 0;
        const MAX_SIZE = 100 * 1024 * 1024; // 100 MB limit

        req.on('data', (chunk: Buffer) => {
          totalSize += chunk.length;
          if (totalSize > MAX_SIZE) {
            res.statusCode = 413;
            res.end(JSON.stringify({error: 'File too large (max 100MB)'}));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });

        req.on('end', () => {
          if (res.writableEnded) return;
          const fileBuffer = Buffer.concat(chunks);
          fs.writeFileSync(destPath, fileBuffer);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: true,
              url: `/api/media/${safeName}`,
              filename: safeName,
              mimeType: EXT_TO_MIME[ext] || contentType,
              size: fileBuffer.length,
            })
          );
        });

        req.on('error', () => {
          if (!res.writableEnded) {
            res.statusCode = 500;
            res.end(JSON.stringify({error: 'Upload error'}));
          }
        });
      } catch {
        res.statusCode = 500;
        res.end(JSON.stringify({error: 'Upload failed'}));
      }
      return;
    }

    // 3. GET /api/media/:filename - stream with HTTP 206 byte-range support for HTML5 video seeking
    if (req.method === 'GET' && pathname.startsWith('/api/media/')) {
      const filename = path.basename(pathname.replace('/api/media/', ''));
      if (!filename || filename.includes('..')) {
        res.statusCode = 400;
        res.end('Invalid filename');
        return;
      }
      const filePath = path.join(mediaDir, filename);
      if (!fs.existsSync(filePath)) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const ext = path.extname(filename).toLowerCase();
      const mimeType = EXT_TO_MIME[ext] || 'application/octet-stream';
      const range = req.headers.range;

      if (range) {
        const parts = String(range).replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        if (isNaN(start) || start >= fileSize || end >= fileSize) {
          res.writeHead(416, {'Content-Range': `bytes */${fileSize}`});
          res.end();
          return;
        }
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': mimeType,
          'Cache-Control': 'public, max-age=31536000',
        });
        fs.createReadStream(filePath, {start, end}).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Accept-Ranges': 'bytes',
          'Content-Type': mimeType,
          'Cache-Control': 'public, max-age=31536000',
        });
        fs.createReadStream(filePath).pipe(res);
      }
      return;
    }

    // 4. DELETE /api/media/:filename
    if (req.method === 'DELETE' && pathname.startsWith('/api/media/')) {
      const filename = path.basename(pathname.replace('/api/media/', ''));
      if (filename && !filename.includes('..')) {
        const filePath = path.join(mediaDir, filename);
        if (fs.existsSync(filePath)) {
          try {
            fs.unlinkSync(filePath);
          } catch {
            // ignore
          }
        }
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ok: true}));
      return;
    }

    return next();
  };

  return {
    name: 'media-upload-and-stream-middleware',
    configureServer(server) {
      server.middlewares.use(handleMediaRequest);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleMediaRequest);
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [mediaUploadPlugin(), liveClassroomPlugin(), arabicTtsPlugin(), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
