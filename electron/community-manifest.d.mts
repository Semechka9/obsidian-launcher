export interface CommunityFile {
  type: 'mod' | 'resourcepack' | 'shader'
  projectId: string
  versionId: string
  enabled?: boolean
  sha1?: string
}

export interface CommunityManifest {
  format: 1
  name: string
  author: string
  description: string
  mcVersion: string
  loader: 'vanilla' | 'fabric' | 'forge'
  loaderVersion: string
  cover: string | null
  files: CommunityFile[]
}

export function validateCommunityManifest(input: unknown): CommunityManifest
