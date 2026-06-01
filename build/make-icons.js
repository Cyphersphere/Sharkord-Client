/**
 * generate-icons.js
 *
 * Run this ONCE before building to create the icon files electron-builder needs.
 * Requires: npm install canvas  (only needed for icon generation, not the app itself)
 *
 * Usage:  node build/generate-icons.js
 *
 * OR — just drop your own 512×512 PNG at build/icon.png and a multi-res .ico
 *      at build/icon.ico and skip this script entirely.
 */

const { createCanvas } = require('canvas')
const fs   = require('fs')
const path = require('path')

const OUT = path.join(__dirname)

// ── Draw the icon ─────────────────────────────────────────────────────
function drawIcon (size) {
  const canvas = createCanvas(size, size)
  const ctx    = canvas.getContext('2d')
  const r      = size / 2
  const cx     = r
  const cy     = r

  // Background circle
  ctx.fillStyle = '#07090d'
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill()

  // Outer glow ring
  ctx.strokeStyle = '#00d2ff'
  ctx.lineWidth    = size * 0.04
  ctx.globalAlpha  = 0.5
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2); ctx.stroke()
  ctx.globalAlpha  = 1

  // Radio / signal waves (three arcs)
  const arcR = [r * 0.35, r * 0.52, r * 0.68]
  ctx.strokeStyle = '#00d2ff'
  ctx.lineWidth   = size * 0.045
  ctx.lineCap     = 'round'
  for (const ar of arcR) {
    ctx.globalAlpha = ar / (r * 0.68)
    ctx.beginPath()
    ctx.arc(cx, cy, ar, Math.PI * 1.1, Math.PI * 1.9)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx, cy, ar, Math.PI * 0.1, Math.PI * 0.9)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // Centre dot
  ctx.fillStyle = '#00d2ff'
  ctx.beginPath(); ctx.arc(cx, cy, size * 0.06, 0, Math.PI * 2); ctx.fill()

  return canvas
}

// ── Save PNG ──────────────────────────────────────────────────────────
function savePng (size, filename) {
  const canvas = drawIcon(size)
  const buf    = canvas.toBuffer('image/png')
  fs.writeFileSync(path.join(OUT, filename), buf)
  console.log(`  ✓  ${filename}  (${size}×${size})`)
}

// ── Minimal ICO writer (multi-res: 16, 32, 48, 256) ───────────────────
function saveIco () {
  const sizes  = [16, 32, 48, 256]
  const pngBufs = sizes.map(s => drawIcon(s).toBuffer('image/png'))

  // ICO header
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)           // reserved
  header.writeUInt16LE(1, 2)           // type: icon
  header.writeUInt16LE(sizes.length, 4)

  // Directory entries (16 bytes each)
  let dataOffset = 6 + sizes.length * 16
  const dirs = []
  for (let i = 0; i < sizes.length; i++) {
    const s   = sizes[i]
    const len = pngBufs[i].length
    const dir = Buffer.alloc(16)
    dir.writeUInt8(s >= 256 ? 0 : s, 0)  // width  (0 = 256)
    dir.writeUInt8(s >= 256 ? 0 : s, 1)  // height (0 = 256)
    dir.writeUInt8(0, 2)                   // color count
    dir.writeUInt8(0, 3)                   // reserved
    dir.writeUInt16LE(1, 4)               // planes
    dir.writeUInt16LE(32, 6)              // bit count
    dir.writeUInt32LE(len, 8)             // size
    dir.writeUInt32LE(dataOffset, 12)     // offset
    dirs.push(dir)
    dataOffset += len
  }

  const ico = Buffer.concat([header, ...dirs, ...pngBufs])
  fs.writeFileSync(path.join(OUT, 'icon.ico'), ico)
  console.log('  ✓  icon.ico  (16, 32, 48, 256)')
}

// ── Linux icon sizes ──────────────────────────────────────────────────
const iconsDir = path.join(OUT, 'icons')
if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir)

console.log('\nGenerating icons…')
savePng(512, 'icon.png')
saveIco()
for (const s of [16, 32, 48, 64, 128, 256, 512]) {
  savePng(s, `icons/${s}x${s}.png`)
}
console.log('\nDone. Icons written to build/\n')
