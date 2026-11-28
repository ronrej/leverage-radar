import sharp from "sharp";
const src = new URL("../public/icon.svg", import.meta.url).pathname;
for (const [n, f] of [[192, "icon-192.png"], [512, "icon-512.png"], [180, "apple-touch-icon.png"]])
  await sharp(src).resize(n, n).png().toFile(new URL(`../public/${f}`, import.meta.url).pathname);
console.log("icons ok");
