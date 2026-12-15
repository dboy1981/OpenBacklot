// 按文件签名识别图片、视频、音频，不信任扩展名。
import test from 'node:test';
import assert from 'node:assert/strict';
import {detectMedia,uploadedExtension,audioExtension} from '../packages/production/media-format.js';

function png() {
  const ihdr=Buffer.alloc(25);ihdr.writeUInt32BE(13,0);ihdr.write('IHDR',4);ihdr.writeUInt32BE(1,8);ihdr.writeUInt32BE(1,12);
  const iend=Buffer.from('0000000049454e44ae426082','hex');
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),ihdr,Buffer.alloc(12),iend]);
}
const jpeg=()=>Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(30),Buffer.from([0xff,0xd9])]);
function webp() {
  const body=Buffer.concat([Buffer.from('WEBPVP8 '),Buffer.alloc(20)]);
  const head=Buffer.alloc(8);head.write('RIFF');head.writeUInt32LE(body.length,4);
  return Buffer.concat([head,body]);
}
const ftyp=brand=>{const b=Buffer.alloc(32);b.writeUInt32BE(32,0);b.write('ftyp',4);b.write(brand,8);return b;};
const wav=()=>{const b=Buffer.alloc(44);b.write('RIFF');b.writeUInt32LE(36,4);b.write('WAVE',8);return b;};

test('图片：PNG、JPEG、WebP 要结构完整，截断或伪装的不认',()=>{
  assert.deepEqual(detectMedia(png()),{kind:'image',ext:'.png',mime:'image/png'});
  assert.deepEqual(detectMedia(jpeg()),{kind:'image',ext:'.jpg',mime:'image/jpeg'});
  assert.deepEqual(detectMedia(webp()),{kind:'image',ext:'.webp',mime:'image/webp'});
  assert.equal(uploadedExtension(png().subarray(0,40)),null,'没有 IEND');
  assert.equal(uploadedExtension(jpeg().subarray(0,30)),null,'没有结尾 FFD9');
  assert.equal(uploadedExtension(Buffer.concat([webp(),Buffer.alloc(4)])),null,'RIFF 长度对不上');
  assert.equal(uploadedExtension(Buffer.from('not an image at all, plain text')),null);
  assert.equal(uploadedExtension(wav()),null,'音频不能当设定图');
});

test('视频：ftyp 盒子按品牌分 mp4、mov、m4a，EBML 头里写 webm 的是 webm',()=>{
  assert.deepEqual(detectMedia(ftyp('isom')),{kind:'video',ext:'.mp4',mime:'video/mp4'});
  assert.equal(detectMedia(ftyp('qt  ')).ext,'.mov');
  assert.deepEqual(detectMedia(ftyp('M4A ')),{kind:'audio',ext:'.m4a',mime:'audio/mp4'});
  const webm=Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.alloc(8),Buffer.from('\x42\x82\x84webm','latin1'),Buffer.alloc(8)]);
  assert.equal(detectMedia(webm).ext,'.webm');
  const mkv=Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.alloc(8),Buffer.from('matroska','latin1')]);
  assert.equal(detectMedia(mkv),null,'不是 webm 的 Matroska 不收');
});

test('音频：WAV 看 RIFF/WAVE，MP3 看 ID3 或帧同步；Uint8Array 也能认',()=>{
  assert.deepEqual(detectMedia(wav()),{kind:'audio',ext:'.wav',mime:'audio/wav'});
  assert.equal(audioExtension(Buffer.from('ID3\x04\x00\x00','latin1')),'.mp3');
  assert.equal(audioExtension(Buffer.from([0xff,0xfb,0x90,0x64])),'.mp3');
  assert.equal(audioExtension(jpeg()),null,'FFD8 不是帧同步');
  assert.equal(detectMedia(new Uint8Array(wav())).ext,'.wav');
  assert.equal(detectMedia(new Uint8Array(png())).ext,'.png');
  assert.equal(detectMedia(Buffer.alloc(0)),null);
  assert.equal(detectMedia('RIFF'),null,'字符串不是文件内容');
});
