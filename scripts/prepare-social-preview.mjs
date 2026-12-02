import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const encoded = (await readFile(resolve(root, "assets/social-preview.jpg.base64"), "utf8")).trim();

if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
  throw new Error("Social preview image data is not valid base64.");
}

const image = Buffer.from(encoded, "base64");
if (image.length < 1000 || image[0] !== 0xff || image[1] !== 0xd8) {
  throw new Error("Social preview image is not a valid JPEG.");
}

await mkdir(resolve(root, "public"), { recursive: true });
await writeFile(resolve(root, "public/social-preview.jpg"), image);
console.log(`Prepared social preview image (${image.length} bytes).`);
