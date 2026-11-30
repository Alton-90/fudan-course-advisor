/**
 * 纯 JavaScript 实现的 AES-128-ECB + PKCS7 加解密模块。
 * 用于兼容复旦教学质量管理平台（ce.fudan.edu.cn）的前端请求加密协议，
 * 零第三方依赖，可同时在浏览器扩展与 Node.js 测试环境中运行。
 */

export const CE_AES_KEY = "nfZYwnW2ppQc3CXr";

// AES 标准 S-box
const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

// AES 逆 S-box
const INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  INV_SBOX[SBOX[i]] = i;
}

const RCON = new Uint8Array([0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function xtime(a) {
  return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0x00)) & 0xff;
}

function mul(a, b) {
  let res = 0;
  let x = a;
  let y = b;
  for (let i = 0; i < 8; i++) {
    if (y & 1) res ^= x;
    x = xtime(x);
    y >>= 1;
  }
  return res;
}

/**
 * 扩展 AES-128 轮密钥（11 组 × 16 字节 = 176 字节）。
 */
function expandKey128(keyBytes) {
  if (keyBytes.length !== 16) {
    throw new Error(`AES-128 密钥长度必须为 16 字节，当前为 ${keyBytes.length}`);
  }
  const w = new Uint8Array(176);
  w.set(keyBytes);
  const temp = new Uint8Array(4);
  for (let i = 16; i < 176; i += 4) {
    temp[0] = w[i - 4];
    temp[1] = w[i - 3];
    temp[2] = w[i - 2];
    temp[3] = w[i - 1];
    if (i % 16 === 0) {
      const t = temp[0];
      temp[0] = SBOX[temp[1]] ^ RCON[i / 16];
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[t];
    }
    w[i] = w[i - 16] ^ temp[0];
    w[i + 1] = w[i - 15] ^ temp[1];
    w[i + 2] = w[i - 14] ^ temp[2];
    w[i + 3] = w[i - 13] ^ temp[3];
  }
  return w;
}

function addRoundKey(state, roundKeys, round) {
  const offset = round * 16;
  for (let i = 0; i < 16; i++) {
    state[i] ^= roundKeys[offset + i];
  }
}

function subBytes(state) {
  for (let i = 0; i < 16; i++) state[i] = SBOX[state[i]];
}

function invSubBytes(state) {
  for (let i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
}

function shiftRows(s) {
  let t;
  // row 1: shift left 1
  t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
  // row 2: shift left 2
  t = s[2]; s[2] = s[10]; s[10] = t;
  t = s[6]; s[6] = s[14]; s[14] = t;
  // row 3: shift left 3 (= right 1)
  t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
}

function invShiftRows(s) {
  let t;
  // row 1: shift right 1
  t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
  // row 2: shift right 2
  t = s[2]; s[2] = s[10]; s[10] = t;
  t = s[6]; s[6] = s[14]; s[14] = t;
  // row 3: shift right 3 (= left 1)
  t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
}

function mixColumns(s) {
  for (let c = 0; c < 4; c++) {
    const i = c * 4;
    const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = mul(a0, 2) ^ mul(a1, 3) ^ a2 ^ a3;
    s[i + 1] = a0 ^ mul(a1, 2) ^ mul(a2, 3) ^ a3;
    s[i + 2] = a0 ^ a1 ^ mul(a2, 2) ^ mul(a3, 3);
    s[i + 3] = mul(a0, 3) ^ a1 ^ a2 ^ mul(a3, 2);
  }
}

function invMixColumns(s) {
  for (let c = 0; c < 4; c++) {
    const i = c * 4;
    const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = mul(a0, 0x0e) ^ mul(a1, 0x0b) ^ mul(a2, 0x0d) ^ mul(a3, 0x09);
    s[i + 1] = mul(a0, 0x09) ^ mul(a1, 0x0e) ^ mul(a2, 0x0b) ^ mul(a3, 0x0d);
    s[i + 2] = mul(a0, 0x0d) ^ mul(a1, 0x09) ^ mul(a2, 0x0e) ^ mul(a3, 0x0b);
    s[i + 3] = mul(a0, 0x0b) ^ mul(a1, 0x0d) ^ mul(a2, 0x09) ^ mul(a3, 0x0e);
  }
}

function encryptBlock(block, roundKeys) {
  const s = new Uint8Array(block);
  addRoundKey(s, roundKeys, 0);
  for (let r = 1; r < 10; r++) {
    subBytes(s);
    shiftRows(s);
    mixColumns(s);
    addRoundKey(s, roundKeys, r);
  }
  subBytes(s);
  shiftRows(s);
  addRoundKey(s, roundKeys, 10);
  return s;
}

function decryptBlock(block, roundKeys) {
  const s = new Uint8Array(block);
  addRoundKey(s, roundKeys, 10);
  for (let r = 9; r >= 1; r--) {
    invShiftRows(s);
    invSubBytes(s);
    addRoundKey(s, roundKeys, r);
    invMixColumns(s);
  }
  invShiftRows(s);
  invSubBytes(s);
  addRoundKey(s, roundKeys, 0);
  return s;
}

function pkcs7Pad(data) {
  const padLen = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + padLen);
  out.set(data);
  out.fill(padLen, data.length);
  return out;
}

function pkcs7Unpad(data) {
  if (data.length === 0 || data.length % 16 !== 0) {
    throw new Error("密文长度不是 16 的整数倍");
  }
  const padLen = data[data.length - 1];
  if (padLen < 1 || padLen > 16) {
    throw new Error("无效的 PKCS7 填充长度");
  }
  for (let i = data.length - padLen; i < data.length; i++) {
    if (data[i] !== padLen) {
      throw new Error("PKCS7 填充校验失败");
    }
  }
  return data.subarray(0, data.length - padLen);
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const clean = b64.trim();
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * 扫描明文中的根 JSON 对象结束位置（等价于 Python json.JSONDecoder().raw_decode）。
 */
function findJsonEndIndex(text) {
  let depth = 0;
  let inString = false;
  let escape = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      depth++;
      started = true;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (started && depth === 0) {
        return i + 1;
      }
    }
  }
  throw new Error("无法在解密结果中定位完整 JSON 对象");
}

/**
 * 解密复旦评教前端 Base64 AES-ECB 请求体，返回 { obj, salt }。
 */
export function decryptCePayload(rawB64, keyStr = CE_AES_KEY) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const roundKeys = expandKey128(encoder.encode(keyStr));
  const cipherBytes = base64ToBytes(rawB64);
  if (cipherBytes.length === 0 || cipherBytes.length % 16 !== 0) {
    throw new Error("加密负载格式无效");
  }
  const plainPadded = new Uint8Array(cipherBytes.length);
  for (let i = 0; i < cipherBytes.length; i += 16) {
    plainPadded.set(decryptBlock(cipherBytes.subarray(i, i + 16), roundKeys), i);
  }
  const plainBytes = pkcs7Unpad(plainPadded);
  const plainText = decoder.decode(plainBytes);
  const endIdx = findJsonEndIndex(plainText);
  const obj = JSON.parse(plainText.slice(0, endIdx));
  const salt = plainText.slice(endIdx);
  return { obj, salt };
}

/**
 * 将 JSON 对象与尾部盐值重新加密为与复旦评教前端一致的 Base64 字符串。
 */
export function encryptCePayload(obj, salt, keyStr = CE_AES_KEY) {
  const encoder = new TextEncoder();
  const roundKeys = expandKey128(encoder.encode(keyStr));
  const plainText = JSON.stringify(obj) + (salt || "");
  const padded = pkcs7Pad(encoder.encode(plainText));
  const encrypted = new Uint8Array(padded.length);
  for (let i = 0; i < padded.length; i += 16) {
    encrypted.set(encryptBlock(padded.subarray(i, i + 16), roundKeys), i);
  }
  return bytesToBase64(encrypted);
}
