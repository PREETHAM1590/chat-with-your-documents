import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { pipeline } from 'node:stream';
import { config } from '../config';
import { AppError, notFound } from '../lib/errors';
import { nameKey, sanitizeDisplayName } from '../lib/sanitize';
import { requireAuth } from '../auth/middleware';
import { detectFileType, MIME } from './validate';
import { readFileStream, removeFiles, removeUserDir, saveFile } from './storage';
import { DeleteAllSchema } from '@rag/shared';
import { parseBody } from '../lib/validate';
import { purgeAfterDelete } from './purge';
import type { Dequeue } from './purge';
import { createUpload, deleteAllDocuments, deleteDocument, getCurrentFile, getDocument, listDocuments, markVersionFailed } from './repo';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function documentsRouter(deps: { enqueue: (versionId: string) => Promise<void>; dequeue: Dequeue; uploadLimiter?: RequestHandler }): Router {
  const r = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1 },
    defParamCharset: 'utf8',
  }).single('file');
  const limiter: RequestHandler = deps.uploadLimiter ?? ((_q, _s, next) => next());

  const parseUpload: RequestHandler = (req, res, next) => {
    upload(req, res, (err: unknown) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, 'PAYLOAD_TOO_LARGE', `File too large. Maximum is ${Math.floor(config.maxUploadBytes / 1024 / 1024)} MB.`));
        }
        return next(new AppError(400, 'BAD_UPLOAD', 'Invalid upload. Send one file in the "file" field.'));
      }
      next(err);
    });
  };

  r.use(requireAuth);

  const handleUpload = async (req: Request, res: Response, targetId?: string) => {
    const userId = req.userId!;
    if (targetId !== undefined && !UUID.test(targetId)) throw notFound('Document');
    const f = req.file;
    if (!f) throw new AppError(400, 'NO_FILE', 'No file uploaded. Use the "file" field.');
    const displayName = sanitizeDisplayName(f.originalname);
    const type = detectFileType(displayName, f.buffer);
    const sha256 = createHash('sha256').update(f.buffer).digest('hex');
    const storagePath = await saveFile(userId, f.buffer);
    let result;
    try {
      result = await createUpload(
        userId,
        { displayName, nameKey: nameKey(displayName), mime: MIME[type], sizeBytes: f.buffer.length, sha256, storagePath },
        targetId,
      );
    } catch (err) {
      await removeFiles([storagePath]);
      // The account was deleted between the auth check and the insert (FK violation on user_id).
      if ((err as { code?: string })?.code === '23503') {
        await removeUserDir(userId).catch(() => {});
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      throw err;
    }
    if (result.unchanged) {
      await removeFiles([storagePath]);
    } else {
      try {
        await deps.enqueue(result.versionId);
      } catch (err) {
        req.log?.error({ err, versionId: result.versionId }, 'enqueue failed');
        await markVersionFailed(userId, result.versionId, 'Processing could not be started. Please upload again.');
        throw new AppError(503, 'QUEUE_UNAVAILABLE', 'Processing could not be started. Please try again shortly.');
      }
    }
    const document = await getDocument(userId, result.documentId);
    res.status(result.unchanged ? 200 : 202).json({ document, unchanged: result.unchanged });
  };

  r.post('/', limiter, parseUpload, async (req, res) => handleUpload(req, res));
  r.post('/:id/versions', limiter, parseUpload, async (req, res) => handleUpload(req, res, String(req.params.id)));

  r.get('/', async (req, res) => {
    res.json({ documents: await listDocuments(req.userId!) });
  });

  r.get('/:id', async (req, res) => {
    const id = String(req.params.id);
    const document = UUID.test(id) ? await getDocument(req.userId!, id) : null;
    if (!document) throw notFound('Document');
    res.json({ document });
  });

  // Registered before the /:id routes only for readability; the paths do not overlap.
  r.delete('/', async (req, res) => {
    parseBody(DeleteAllSchema, req.body);
    const removed = await deleteAllDocuments(req.userId!);
    await purgeAfterDelete(removed, deps.dequeue);
    res.json({ deleted: removed.deleted });
  });

  r.delete('/:id', async (req, res) => {
    const id = String(req.params.id);
    const removed = UUID.test(id) ? await deleteDocument(req.userId!, id) : null;
    if (!removed) throw notFound('Document');
    await purgeAfterDelete(removed, deps.dequeue);
    res.status(204).end();
  });

  r.get('/:id/file', async (req, res, next) => {
    const id = String(req.params.id);
    const file = UUID.test(id) ? await getCurrentFile(req.userId!, id) : null;
    if (!file) throw notFound('Document');
    const stream = readFileStream(file.path);
    try {
      await once(stream, 'open');
    } catch {
      stream.destroy();
      next(notFound('File'));
      return;
    }
    res.setHeader('Content-Type', file.mime);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    pipeline(stream, res, () => {
      /* client aborts / mid-stream errors: pipeline destroys both sides */
    });
  });

  return r;
}
