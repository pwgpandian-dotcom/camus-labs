// File storage (like Supabase Storage): product images.
// Saved on disk in UPLOAD_DIR (mount it as a volume in Docker). Served publicly at /files/...
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { HttpError, notFound } = require('../errors');
const { allow, MANAGERS } = require('../middleware/auth');

const uploadDir = () => path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads'));
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

module.exports = (db) => {
  const r = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: (Number(process.env.MAX_UPLOAD_MB) || 2) * 1024 * 1024 },
    fileFilter: (_req, file, cb) => cb(TYPES[file.mimetype] ? null : new HttpError(400, 'Only JPG, PNG or WEBP images'), !!TYPES[file.mimetype]),
  });

  const removeOld = (url) => {
    if (!url || !url.startsWith('/files/')) return;
    const file = path.join(uploadDir(), url.slice('/files/'.length));
    if (file.startsWith(uploadDir())) fs.promises.unlink(file).catch(() => {});
  };

  // POST /products/:id/image   (multipart form, field name "image")
  r.post('/products/:id/image', allow(...MANAGERS), (req, res, next) => upload.single('image')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'Image too large'));
    next(err);
  }), async (req, res) => {
    const p = await db.one('SELECT id, image_url FROM products WHERE id = $1 AND store_id = $2', [req.params.id, req.auth.storeId]);
    if (!p) throw notFound('Product');
    if (!req.file) throw new HttpError(400, 'Send the file in a form field named "image"');
    const rel = `${req.auth.storeId}/products/${crypto.randomUUID()}${TYPES[req.file.mimetype]}`;
    const abs = path.join(uploadDir(), rel);
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, req.file.buffer);
    const url = '/files/' + rel;
    await db.query('UPDATE products SET image_url = $2, updated_at = now() WHERE id = $1', [p.id, url]);
    removeOld(p.image_url);
    res.status(201).json({ image_url: url });
  });

  r.delete('/products/:id/image', allow(...MANAGERS), async (req, res) => {
    const p = await db.one('SELECT id, image_url FROM products WHERE id = $1 AND store_id = $2', [req.params.id, req.auth.storeId]);
    if (!p) throw notFound('Product');
    await db.query('UPDATE products SET image_url = NULL, updated_at = now() WHERE id = $1', [p.id]);
    removeOld(p.image_url);
    res.status(204).end();
  });

  return r;
};
module.exports.uploadDir = uploadDir;
