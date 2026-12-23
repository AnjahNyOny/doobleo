import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

// Dossiers temporaires d'une partie, vidés automatiquement (voir plugins/cleanup.ts)
export const RECORDING_PREFIX = 'sessions/recordings/'
export const MIX_PREFIX = 'sessions/mixes/'
export const MIX_TTL_MS = 30 * 60_000
export const RECORDING_TTL_MS = 3 * 60 * 60_000

let _s3: S3Client | null = null

function getS3Client(): S3Client {
  if (_s3) return _s3
  const config = useRuntimeConfig()
  _s3 = new S3Client({
    region: config.s3Region || 'auto',
    endpoint: config.s3Endpoint,
    credentials: {
      accessKeyId: config.s3AccessKeyId,
      secretAccessKey: config.s3SecretAccessKey,
    },
    forcePathStyle: true,
  })
  return _s3
}

// ─── Générer une URL présignée pour upload direct depuis le navigateur ──────

export async function generateUploadPresignedUrl(
  key: string,
  contentType: string,
  expiresIn = 300, // 5 minutes
  contentLength?: number // si fourni, le stockage refuse toute autre taille
): Promise<string> {
  const config = useRuntimeConfig()
  const s3 = getS3Client()
  const command = new PutObjectCommand({
    Bucket: config.s3BucketName,
    Key: key,
    ContentType: contentType,
    ContentLength: contentLength,
  })
  return getSignedUrl(s3, command, { expiresIn })
}

// ─── Uploader un fichier directement depuis le serveur ─────────────────────────

export async function uploadFileToS3(
  key: string,
  body: Buffer | Uint8Array | string,
  contentType: string
): Promise<string> {
  const config = useRuntimeConfig()
  const s3 = getS3Client()
  await s3.send(
    new PutObjectCommand({
      Bucket: config.s3BucketName,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  )
  return getPublicUrl(key)
}

// ─── Générer une URL présignée pour téléchargement (lien temporaire) ────────

export async function generateDownloadPresignedUrl(
  key: string,
  expiresIn = 1800, // 30 minutes
  downloadAs?: string // force le téléchargement sous ce nom
): Promise<string> {
  const config = useRuntimeConfig()
  const s3 = getS3Client()
  const command = new GetObjectCommand({
    Bucket: config.s3BucketName,
    Key: key,
    ResponseContentDisposition: downloadAs ? `attachment; filename="${downloadAs}"` : undefined,
  })
  return getSignedUrl(s3, command, { expiresIn })
}

// ─── Supprimer un objet du bucket ────────────────────────────────────────────

export async function deleteS3Object(key: string): Promise<void> {
  const config = useRuntimeConfig()
  const s3 = getS3Client()
  await s3.send(
    new DeleteObjectCommand({
      Bucket: config.s3BucketName,
      Key: key,
    })
  )
}

// ─── Supprimer les objets d'un dossier plus vieux qu'une durée donnée ────────

export async function deleteObjectsOlderThan(prefix: string, maxAgeMs: number): Promise<void> {
  const Bucket = useRuntimeConfig().s3BucketName
  const s3 = getS3Client()
  const limit = Date.now() - maxAgeMs
  let ContinuationToken: string | undefined

  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken })
    )
    const expired = (page.Contents ?? []).filter(
      (o) => o.Key?.startsWith(prefix) && o.LastModified && o.LastModified.getTime() < limit
    )
    if (expired.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket,
          Delete: { Objects: expired.map((o) => ({ Key: o.Key! })), Quiet: true },
        })
      )
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (ContinuationToken)
}

// ─── Construire l'URL publique d'un objet ────────────────────────────────────

export function getPublicUrl(key: string): string {
  const config = useRuntimeConfig()
  return `${config.s3PublicUrl}/${key}`
}

// ─── Extraire la clé S3 depuis une URL publique ──────────────────────────────

export function extractKeyFromUrl(url: string): string {
  const config = useRuntimeConfig()
  try {
    const parsed = new URL(url)
    let key = parsed.pathname
    const bucketPrefix = `/${config.s3BucketName}/`
    if (key.startsWith(bucketPrefix)) {
      key = key.substring(bucketPrefix.length)
    } else if (key.startsWith('/')) {
      key = key.substring(1)
    }
    return key
  } catch {
    // Fallback in case of malformed URL
    let key = url.replace(`${config.s3PublicUrl}/`, '')
    const queryIndex = key.indexOf('?')
    if (queryIndex !== -1) {
      key = key.substring(0, queryIndex)
    }
    return key
  }
}

// ─── Générer une clé unique pour un média ────────────────────────────────────

export function generateMediaKey(
  type: 'video' | 'audio' | 'thumbnail' | 'recording' | 'output',
  filename: string
): string {
  const timestamp = Date.now()
  const random = Math.random().toString(36).slice(2, 8)
  const ext = filename.split('.').pop()
  return `${type}/${timestamp}-${random}.${ext}`
}
