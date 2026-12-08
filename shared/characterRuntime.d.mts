export type CharacterRuntimeRisk = 'content' | 'local-scripts' | 'remote-code'

export interface CharacterRuntimeCapability {
  id: 'world-book' | 'regex' | 'tavern-helper' | 'depth-prompt' | 'interactive-html' | 'template' | 'mvu'
  label: string
  count?: number
}

export interface CharacterRuntimeAnalysis {
  runtime: 'aibar' | 'st-compat'
  requiresCompatibility: boolean
  risk: CharacterRuntimeRisk
  capabilities: CharacterRuntimeCapability[]
  worldBookEntries: number
  regexScripts: number
  helperScripts: number
  usesRemoteCode: boolean
}

export function analyzeCharacterRuntime(character: unknown): CharacterRuntimeAnalysis
