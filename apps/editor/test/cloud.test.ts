import { describe, expect, it } from 'vitest';
import { deriveKey, envelopeSalt, newSalt, open, openText, seal, sealText } from '../src/cloud/crypto';

const salt = newSalt();

describe('cloud crypto', () => {
  it('round-trips text with a passphrase', async () => {
    const key = await deriveKey('correct horse battery staple', salt);
    const sealed = await sealText(key, salt, '{"reply":"hello"}');
    expect(sealed).not.toContain('hello');
    expect(envelopeSalt(sealed)).toBe(salt);
    expect(await openText(key, sealed)).toBe('{"reply":"hello"}');
  });

  it('round-trips design bytes', async () => {
    const key = await deriveKey('passphrase', salt);
    const bytes = new Uint8Array(2048);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const sealed = await seal(key, salt, bytes);
    expect(Array.from(await open(key, sealed))).toEqual(Array.from(bytes));
  });

  it('refuses the wrong passphrase and tampered data', async () => {
    const key = await deriveKey('one', salt);
    const other = await deriveKey('two', salt);
    const sealed = await sealText(key, salt, 'secret');
    await expect(openText(other, sealed)).rejects.toThrow();
    const envelope = JSON.parse(sealed);
    const ct = envelope.ct as string;
    envelope.ct = `${ct.slice(0, -4)}AAAA`;
    await expect(open(key, JSON.stringify(envelope))).rejects.toThrow();
  });

  it('uses a fresh salt per vault but keeps it stable in the envelope', () => {
    expect(newSalt()).not.toBe(newSalt());
    expect(Buffer.from(newSalt(), 'base64')).toHaveLength(16);
  });
});
