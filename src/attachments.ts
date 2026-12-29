import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';

export interface Attachment {
  id: string;
  name: string;
  path: string;
  size: number;
  image: string;
}
export interface Upload {
  name: string;
  data: string;
}
const maxBytes = 24 * 1024 * 1024;
export function imageType(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6))) return 'image/gif';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  return '';
}
export function storeAttachments(dir: string, uploads: Upload[] | undefined): Attachment[] {
  if (uploads === undefined) return [];
  if (!Array.isArray(uploads) || uploads.length > 10) throw Error('Choose up to 10 attachments.');
  let total = 0;
  const decoded = uploads.map((u) => {
    if (
      typeof u?.name !== 'string' ||
      typeof u.data !== 'string' ||
      u.data.length % 4 !== 0 ||
      /[^A-Za-z0-9+/=]/.test(u.data)
    )
      throw Error('Invalid attachment.');
    const name =
      u.name
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 240) || 'attachment';
    const bytes = Buffer.from(u.data, 'base64');
    if (bytes.toString('base64') !== u.data) throw Error('Invalid attachment encoding.');
    total += bytes.length;
    if (total > maxBytes) throw Error('Attachments must total 24 MiB or less.');
    const image = imageType(bytes),
      id = randomUUID(),
      ext = extname(name);
    if (image && bytes.length > 7 * 1024 * 1024) throw Error('Images must be 7 MiB or smaller.');
    const attachment: Attachment = {
      id,
      name,
      size: bytes.length,
      image,
      path: join(dir, id + (/^[.][a-z0-9]{1,12}$/i.test(ext) ? ext : '')),
    };
    return { bytes, attachment };
  });
  if (!decoded.length) return [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const saved: Attachment[] = [];
  try {
    for (const { bytes, attachment } of decoded) {
      writeFileSync(attachment.path, bytes, { mode: 0o600, flag: 'wx' });
      saved.push(attachment);
    }
  } catch (err) {
    for (const file of saved) rmSync(file.path, { force: true });
    throw err;
  }
  return saved;
}
