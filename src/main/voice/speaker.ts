// Speaker verification math. Pure functions; the embedding model lives in engines.ts.

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) throw new Error('Embedding size mismatch')
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}

/** Mean of L2-normalised embeddings: the stored voiceprint. */
export function meanEmbedding(embeddings: ArrayLike<number>[]): Float32Array {
  if (embeddings.length === 0) throw new Error('No embeddings')
  const dim = embeddings[0]!.length
  const out = new Float32Array(dim)
  for (const e of embeddings) {
    if (e.length !== dim) throw new Error('Embedding size mismatch')
    let norm = 0
    for (let i = 0; i < dim; i++) norm += e[i]! * e[i]!
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < dim; i++) out[i]! += e[i]! / norm / embeddings.length
  }
  return out
}

export type Verification = { verified: boolean; score: number }

export function verifySpeaker(
  voiceprint: ArrayLike<number>,
  embedding: ArrayLike<number>,
  threshold: number
): Verification {
  const score = cosineSimilarity(voiceprint, embedding)
  return { verified: score >= threshold, score }
}

export type StoredVoiceprint = { dim: number; embedding: number[]; samples: number; createdAt: string }

export function parseVoiceprint(json: string): StoredVoiceprint {
  const v = JSON.parse(json) as StoredVoiceprint
  if (
    !Number.isInteger(v.dim) ||
    !Array.isArray(v.embedding) ||
    v.embedding.length !== v.dim ||
    !v.embedding.every((n) => Number.isFinite(n))
  ) {
    throw new Error('Voiceprint file is corrupt')
  }
  return v
}
