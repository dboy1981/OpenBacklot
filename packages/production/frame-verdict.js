// 出片前关口与首帧图的版本指纹：内容一改，对应的结论自动失效。
import {createHash} from 'node:crypto';
import {describes} from './frame-prompt.js';

export const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16);
export const frameFingerprint=(row,data)=>fingerprint([row.image_file,describes(data)]);
