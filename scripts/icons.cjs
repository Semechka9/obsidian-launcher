// Rebuild Obsidian's faceted mark, skin fallback and pixel inventory icons.
const fs = require('node:fs')
const path = require('node:path')
const { deflateSync } = require('node:zlib')
const dir = path.resolve(__dirname, '../public/art')
fs.mkdirSync(dir, { recursive: true })
const crcTable = Array.from({length: 256}, (_, i) => {
  let n = i
  for (let j = 0; j < 8; j++) n = (n & 1 ? 0xedb88320 : 0) ^ (n >>> 1)
  return n >>> 0
})
function chunk(type, data) {
  const name = Buffer.from(type)
  const buf = Buffer.alloc(data.length + 12)
  buf.writeUInt32BE(data.length); name.copy(buf, 4); data.copy(buf, 8)
  let crc = -1
  for (const c of Buffer.concat([name, data])) crc = crcTable[(crc ^ c) & 255] ^ (crc >>> 8)
  buf.writeUInt32BE((crc ^ -1) >>> 0, buf.length - 4)
  return buf
}
function draw(name, polys, size, antialias = 2) {
  const image = Buffer.alloc((size * 4 + 1) * size)
  const shapes = polys.map(([color, points]) => ({ color: color.match(/../g).map(c => parseInt(c, 16)), points }))
  function inside(x,y,points) {
    let hit = false
    for (let i=0, j=points.length-1; i<points.length; j=i++) {
      const [a,b] = points[i], [c,d] = points[j]
      if ((b>y)!==(d>y) && x < (c-a)*(y-b)/(d-b)+a) hit = !hit
    }
    return hit
  }
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    let r=0, g=0, b=0, a=0
    for(let sy=0;sy<antialias;sy++) for(let sx=0;sx<antialias;sx++) {
      const xx=(x+(sx+.5)/antialias)*64/size, yy=(y+(sy+.5)/antialias)*64/size
      for (let i=shapes.length-1; i>=0; --i) if(inside(xx,yy,shapes[i].points)) {
        const col=shapes[i].color; r+=col[0]; g+=col[1]; b+=col[2]; a++; break
      }
    }
    if(a) { const p=(size*4+1)*y+x*4+1; image.set([r/a,g/a,b/a,255*a/(antialias**2)],p) }
  }
  const head=Buffer.alloc(13); head.writeUInt32BE(size); head.writeUInt32BE(size,4); head[8]=8; head[9]=6
  const file=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(image)),chunk('IEND',Buffer.alloc(0))])
  if(name) fs.writeFileSync(path.join(dir,name+'.png'),file)
  return file
}
const shard=[
  ['8e61ea',[[7,38],[17,19],[41,3],[53,17],[57,36],[42,55],[18,61]]],
  ['b997ff',[[7,38],[17,19],[41,3],[31,26]]],
  ['ead5ff',[[17,19],[41,3],[35,13]]],
  ['a16cfa',[[41,3],[53,17],[42,26],[31,26]]],
  ['7144ce',[[31,26],[42,26],[32,48],[18,61],[23,41]]],
  ['6434c6',[[7,38],[31,26],[23,41],[18,61]]],
  ['a37bff',[[53,17],[57,36],[42,55],[42,26]]],
  ['754cda',[[42,26],[42,55],[18,61],[32,48]]],
  ['c9a5ff',[[31,26],[41,3],[34,23]]]
]
const icon=draw(null,shard,256)
const largeIcon=draw('obsidian',shard,512)
const icoHead=Buffer.alloc(22); icoHead.writeUInt16LE(1,2); icoHead.writeUInt16LE(1,4); icoHead.writeUInt16LE(1,10)
icoHead.writeUInt16LE(32,12); icoHead.writeUInt32LE(icon.length,14); icoHead.writeUInt32LE(22,18)
fs.writeFileSync(path.join(dir,'obsidian.ico'),Buffer.concat([icoHead,icon]))
function icnsElement(type, bytes) {
  const head=Buffer.alloc(8)
  head.write(type,0,4,'ascii'); head.writeUInt32BE(bytes.length+8,4)
  return Buffer.concat([head,bytes])
}
fs.writeFileSync(path.join(dir,'obsidian.icns'),icnsElement('icns',Buffer.concat([
  icnsElement('ic07',draw(null,shard,128)),icnsElement('ic08',icon),icnsElement('ic09',largeIcon)
])))
function face(origin,u,v,grid,colors) {
  const rowCount=grid.length, colCount=grid[0].length
  const point=(x,y)=>[origin[0]+u[0]*x/colCount+v[0]*y/rowCount,origin[1]+u[1]*x/colCount+v[1]*y/rowCount]
  return grid.flatMap((line,y)=>Array.from(line,(c,x)=>[colors[c],[point(x,y),point(x+1,y),point(x+1,y+1),point(x,y+1)]]))
}
const faceColors={a:'3a2630',b:'553331',c:'694639',d:'986448',e:'bd805a',f:'d1976d',g:'44406b',h:'d4cbbe',i:'74483c',j:'9a6450'}
const avatar=[
 ...face([4,19],[23,-12],[32,10],['aabbaacc','bacbcabb','ccbcbabc','abacbaac','bbcbcabc','babbccab','acbbacba','bbccbcaa'],faceColors),
 ...face([4,19],[23,10],[0,29],['abababab','bbbaaaab','cbabbbbb','bcbdddbb','dddeeeeb','ddeeefde','dddeddde','iiddiddi'],faceColors),
 ...face([27,29],[32,-10],[0,29],['abbbaaba','bccbbcab','ccfeefac','dfefffee','ehgffghd','dffejffe','eeaiiaee','iiaaaaii'],faceColors)
]
draw('player',avatar,96,2)
function cube(x,y,s,top,left,right) {
  return [[top,[[x,y],[x+s,y+s*.51],[x,y+s],[x-s,y+s*.5]]],
          [left,[[x-s,y+s*.5],[x,y+s],[x,y+2*s],[x-s,y+s*1.5]]],
          [right,[[x,y+s],[x+s,y+s*.51],[x+s,y+s*1.5],[x,y+2*s]]]]
}
draw('sodium',[...cube(31,5,13,'c8ff9d','76da55','378b4d'),...cube(20,25,13,'8cf674','4bbd57','286744'),...cube(42,23,13,'adf083','58bf5b','287b4e'),...cube(31,36,9,'90ed68','46ad49','2b7644')],64)
draw('iris',[['bf7cff',[[4,47],[31,9],[58,48],[33,58]]],['633b95',[[4,47],[31,9],[22,43],[33,58]]],['e6bafd',[[31,9],[58,48],[39,38]]],['6fccec',[[18,40],[27,32],[54,44],[58,48]]],['87d374',[[16,42],[20,38],[58,48],[53,50]]],['e9c866',[[13,45],[17,41],[53,50],[48,52]]],['ef897b',[[10,47],[14,44],[48,52],[41,55]]]],64)
draw('fabric',[...cube(31,28,19,'bcae8d','826e58','615745'),...cube(31,22,15,'ead6a8','a5916d','887a5c'),...cube(31,17,15,'e7d3a7','b8a684','97866b'),...cube(31,13,15,'f0e5c8','cbbca1','a29679'),...cube(31,7,18,'e0cda7','ae9875','8b775c'),...cube(31,10,6,'5e5548','8e8068','a39476')],64)
