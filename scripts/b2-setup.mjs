// Creates the Backblaze B2 bucket, sets the CORS rule the browser needs, and
// checks that the credentials can write and read an object.
//
//   B2_KEY_ID=... B2_APP_KEY=... B2_BUCKET=opentempl node scripts/b2-setup.mjs
//
// The region is read from the account, so B2_REGION is optional. At the end it
// prints the values to put in .env and in the deployment environment.
import { createHash, createHmac } from 'node:crypto';

function env(name) {
  return (process.env[name] ?? '').trim();
}

const keyId = env('B2_KEY_ID');
const appKey = env('B2_APP_KEY');
const bucket = env('B2_BUCKET') || 'opentempl';
const origin = env('APP_ORIGIN') || 'http://localhost:5181';

if (!keyId || !appKey) {
  console.error('Set B2_KEY_ID and B2_APP_KEY.');
  process.exit(1);
}

const basic = Buffer.from(`${keyId}:${appKey}`).toString('base64');

async function b2(path, body, token, base = 'https://api.backblazeb2.com') {
  const response = await fetch(`${base}/b2api/v4/${path}`, {
    method: 'POST',
    headers: token ? { authorization: token, 'content-type': 'application/json' } : { authorization: `Basic ${basic}`, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.status?.message || `Backblaze answered ${response.status}`);
    error.code = data.status?.code;
    throw error;
  }
  return data;
}

const account = await b2('b2_authorize_account');
const token = account.authorizationToken;
const region = (account.apiInfo?.storageApi?.s3ApiUrl ?? '').replace(/^https:\/\/s3\./, '').replace(/\.backblazeb2\.com.*$/, '');
const endpoint = account.apiInfo?.storageApi?.s3ApiUrl;
console.log(`Account ${account.accountId}, region ${region}.`);

let bucketId = null;
const apiUrl = account.apiInfo?.storageApi?.apiUrl ?? 'https://api.backblazeb2.com';
const listed = await b2('b2_list_buckets', { accountId: account.accountId, bucketName: bucket }, token, apiUrl);
const found = (listed.buckets || []).find((b) => b.bucketName === bucket);
if (found) {
  bucketId = found.bucketId;
  console.log(`Bucket ${bucket} is there (${bucketId}).`);
} else {
  const created = await b2('b2_create_bucket', { accountId: account.accountId, bucketName: bucket, bucketType: 'allPrivate' }, token, apiUrl);
  bucketId = created.bucketId;
  console.log(`Bucket ${bucket} created (${bucketId}).`);
}

// CORS through the S3 API: the browser uploads straight to Backblaze, so the
// bucket has to allow PUT and GET from the app's origin.
const corsXml = `<?xml version="1.0" encoding="UTF-8"?>
<CORSConfiguration><CORSRule>${[origin, 'https://opentempl.org', 'https://www.opentempl.org']
  .map((value) => `<AllowedOrigin>${value}</AllowedOrigin>`)
  .join('')}<AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`;

async function s3Signed(method, query, body) {
  const host = new URL(endpoint).host;
  const stamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const payloadHash = sha256(body);
  const contentMd5 = createHash('md5').update(body).digest('base64');
  const canonicalHeaders = `content-md5:${contentMd5}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${stamp}\n`;
  const signedHeaders = 'content-md5;host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [method, `/${bucket}`, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${appKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const response = await fetch(`${endpoint}/${bucket}?${query}`, {
    method,
    headers: {
      authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': stamp,
      'content-md5': contentMd5,
    },
    body: body || undefined,
  });
  return { status: response.status, text: await response.text() };
}

const corsPut = await s3Signed('PUT', 'cors=', corsXml);
if (corsPut.status < 300) {
  console.log('CORS rule set on the bucket.');
} else {
  console.log(`The CORS rule could not be set here (${corsPut.status}): ${corsPut.text.slice(0, 300)}`);
  console.log(JSON.stringify({ CORSRules: [{ AllowedOrigins: [origin], AllowedMethods: ['GET', 'PUT'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }] }, null, 2));
}

function uriEncode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}
function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

async function s3(method, path, body) {
  const host = new URL(endpoint).host;
  const stamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const params = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${keyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': '900',
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalQuery = Object.keys(params)
    .sort()
    .map((name) => `${uriEncode(name)}=${uriEncode(params[name])}`)
    .join('&');
  const payload = body ?? '';
  const canonicalRequest = [method, path, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${appKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const response = await fetch(`${endpoint}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`, {
    method,
    headers: { 'content-type': 'application/octet-stream' },
    body: payload || undefined,
  });
  return { status: response.status, text: await response.text() };
}

const key = `setup-check-${Date.now()}.txt`;
const put = await s3('PUT', `/${bucket}/${key}`, 'opentempl setup check');
if (put.status >= 300) {
  console.error(`The key cannot write to the bucket (${put.status}): ${put.text.slice(0, 300)}`);
  process.exit(1);
}
const got = await s3('GET', `/${bucket}/${key}`);
console.log(got.status < 300 ? 'Write and read both work.' : `The bucket read failed (${got.status}).`);
await s3('DELETE', `/${bucket}/${key}`);

console.log('\nPut these in .env (and in the deployment environment):');
console.log(`B2_KEY_ID=${keyId}`);
console.log('B2_APP_KEY=<the application key>');
console.log(`B2_BUCKET=${bucket}`);
console.log(`B2_REGION=${region}`);
