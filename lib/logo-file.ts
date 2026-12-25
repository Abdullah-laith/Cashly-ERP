const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** File ending for the picture types the storage accepts, or '' for any other file. */
export const imageExtension = (file: File) => TYPES[file.type] || '';
