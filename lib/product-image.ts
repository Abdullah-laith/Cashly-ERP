import { supabase } from '@/lib/supabase';

const BUCKET = 'product-images';
const MAX_SIDE = 600;
const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp'];
export const PRODUCT_IMAGE_ACCEPT = ACCEPTED.join(',');

/** Re-draws the picture on a canvas: shrinks it, drops EXIF/GPS and any embedded payload, outputs WebP (JPEG on Safari). */
export async function prepareProductImage(file: File): Promise<Blob> {
  if (!ACCEPTED.includes(file.type)) throw new Error('اختر صورة PNG أو JPG أو WEBP');
  if (file.size > 10 * 1024 * 1024) throw new Error('حجم الصورة يجب ألا يتجاوز 10 ميغابايت');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('تعذر قراءة الصورة، جرّب صورة ثانية'); }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const draw = canvas.getContext('2d')!;
  draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string, quality: number) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
  let blob = await encode('image/webp', 0.75);
  if (blob?.type !== 'image/webp') {
    // Safari cannot write WebP. JPEG has no transparency: put white behind the picture instead of black.
    draw.globalCompositeOperation = 'destination-over'; draw.fillStyle = '#fff'; draw.fillRect(0, 0, canvas.width, canvas.height);
    blob = await encode('image/jpeg', 0.8);
  }
  if (!blob || !['image/webp', 'image/jpeg'].includes(blob.type)) throw new Error('المتصفح لا يدعم تحويل الصور، حدّث المتصفح');
  if (blob.size > 1024 * 1024) throw new Error('الصورة كبيرة بعد الضغط، جرّب صورة أبسط');
  return blob;
}

/** Uploads to <organization_id>/<uuid>.webp or .jpg (the only path the DB and storage policies accept). */
export async function uploadProductImage(organizationId: string, image: Blob): Promise<string> {
  const path = `${organizationId}/${crypto.randomUUID()}.${image.type === 'image/jpeg' ? 'jpg' : 'webp'}`;
  // Paths are never reused, so a long browser cache is safe and saves free-plan egress.
  const { error } = await supabase.storage.from(BUCKET).upload(path, image, { contentType: image.type, upsert: false, cacheControl: '2592000' });
  if (error) throw error;
  return path;
}

/** Best effort: a leftover file only costs storage, never correctness. */
export async function removeProductImage(path?: string | null) {
  if (path) await supabase.storage.from(BUCKET).remove([path]).catch(() => undefined);
}

export const productImageUrl = (path?: string | null) => path ? supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl : '';
