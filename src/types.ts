import type { Storage } from 'unstorage'

export type DetectionSource = 'html' | 'endpoint' | 'js' | 'payload' | 'inferred'

export interface DetectInputObject {
  html: string
  url?: string
  finalUrl?: string
  headers?: Record<string, string>
}

export type DetectInput = string | URL | DetectInputObject

export interface DetectOptions {
  url?: string
  fetch?: typeof fetch
  userAgent?: string
  timeout?: number
  scanJs?: boolean
  scanRoutes?: boolean
  probeEndpoints?: boolean
  maxJsRequests?: number
  maxJsBytes?: number
  hosting?: boolean
  domainAge?: boolean
  cache?: Storage<DetectCacheArtifact> | false
  cacheKey?: string
  cacheNamespace?: string
  cacheMaxAge?: number
  cacheBust?: boolean
  moduleDetectors?: readonly ModuleDetectorPreset[] | false
}

export interface DetectionSignal {
  name: string
  weight: number
  source: DetectionSource
  description?: string
}

export interface DetectedPackage {
  name: string
  version: string | null
  versionRange?: string | null
  certainty?: 'confirmed' | 'inferred'
  confidence: number
  source: DetectionSource
  signals: string[]
}

export interface DetectedModule {
  name: string
  packageName: string
  version: string | null
  versionRange?: string | null
  certainty: 'confirmed' | 'inferred' | 'possible'
  confidence?: number
  source: DetectionSource
  signals: string[]
}

export type ModuleDetectorCollection = 'official' | 'community'

export interface NuxtModuleDefinition {
  name: string
  packageName: string
  collection: ModuleDetectorCollection
}

export interface ModuleHtmlResource {
  src?: string
  href?: string
  type?: string
  rel?: string
  id?: string
  innerHTML?: string
  attributes: Record<string, string>
}

export interface ModuleHtmlDetectorContext {
  nodeName: string
  attributes: Record<string, string>
  text: string
  baseUrl: string | null
  resource: ModuleHtmlResource | null
  hasNuxtPath: (value: string | undefined) => boolean
  emitModule: (module: DetectedModule) => void
  emitPackage: (pkg: DetectedPackage) => void
}

export type ModuleHtmlDetector = (context: ModuleHtmlDetectorContext) => void

export interface ModuleJsFingerprint extends NuxtModuleDefinition {
  signal: string
  re: RegExp
  version?: (js: string) => string | null
  certainty?: DetectedModule['certainty'] | ((version: string | null) => DetectedModule['certainty'])
  confidence?: number | ((version: string | null) => number)
  packageSignal?: string
}

export interface ModuleHeaderDetectorContext {
  headers: Record<string, string>
  getHeader: (name: string) => string | undefined
  emitModule: (module: DetectedModule) => void
}

export type ModuleHeaderDetector = (context: ModuleHeaderDetectorContext) => void

export interface ModuleEndpointProbeContext {
  url: string
  body: string
  status: number
  contentType: string | null
  isJsonLikeResponse: () => boolean
  moduleVersion: () => string | null
  emitModule: (module: DetectedModule) => void
  emitPackage: (pkg: DetectedPackage) => void
}

export interface ModuleEndpointProbe {
  path: string
  base: 'origin' | 'base'
  detect: (context: ModuleEndpointProbeContext) => void
}

export interface ModuleInferContext {
  modules: DetectedModule[]
  routes?: NuxtRouteTable | null
  emitModule: (module: DetectedModule) => void
}

export type ModuleInferDetector = (context: ModuleInferContext) => void

export interface ModuleDetectorPreset {
  name: string
  collection: ModuleDetectorCollection
  modules: readonly NuxtModuleDefinition[]
  htmlDetectors?: readonly ModuleHtmlDetector[]
  jsFingerprints?: readonly ModuleJsFingerprint[]
  headerDetectors?: readonly ModuleHeaderDetector[]
  endpointProbes?: readonly ModuleEndpointProbe[]
  inferModules?: ModuleInferDetector
}

/** How a dynamic segment matches, read from vue-router's path syntax. */
export type RouteParamKind
  = | 'plain'
  /** `:id?`: the segment may be absent. */
    | 'optional'
  /** `:id+` or `:id*`: one segment or more (`*` also allows none). */
    | 'repeatable'
  /** `:slug(.*)*`: the rest of the path, Nuxt's `[...slug].vue`. */
    | 'catch-all'

export interface RouteParam {
  name: string
  kind: RouteParamKind
  /** A custom pattern, kept as text. Never compiled. */
  regex?: string
}

export type RouteTemplateKind = 'static' | 'dynamic' | 'catch-all' | 'stub'

export interface RouteTemplate {
  /** The route name without its locale suffix. Null for an unnamed record. */
  name: string | null
  /** The vue-router path with any locale prefix removed, nested children joined to their parent. */
  path: string
  kind: RouteTemplateKind
  params: RouteParam[]
  /** Locale code to the path served for that locale, when the table is localised. */
  localePaths?: Record<string, string>
  aliases?: string[]
  /** A stub's literal redirect target, or null when the target is computed at runtime. */
  redirect?: string | null
}

/**
 * How `@nuxtjs/i18n` lays locales out, as far as the table proves it.
 * `per-domain`: every locale serves the same paths. `unknown`: the copies do
 * not name one default locale, such as `multiDomainLocales`, or several
 * locales serving different unprefixed paths.
 */
export type RouteTableLocaleStrategy = 'prefix' | 'prefix_except_default' | 'prefix_and_default' | 'per-domain' | 'unknown'

export interface RouteTableLocales {
  codes: string[]
  defaultLocale: string | null
  strategy: RouteTableLocaleStrategy
}

export interface NuxtRouteTable {
  /** The app `baseURL` the routes sit under, when read from HTML. Null reads as `/`. */
  baseUrl?: string | null
  templates: RouteTemplate[]
  /**
   * Null when no route name carries a locale suffix: no route-level locales.
   * That does not mean the site has no i18n (`no_prefix` adds no suffix).
   */
  locales: RouteTableLocales | null
  /** Records read from the table, nested ones included. */
  recordCount: number
  /** A cap stopped the read: some records or templates are missing. */
  truncated: boolean
}

export type NuxtRouteTableScan
  = | { _tag: 'found', table: NuxtRouteTable }
  /** No route table in the chunk. */
    | { _tag: 'none' }
  /** A candidate ran past the parse window. */
    | { _tag: 'too-large' }
  /** A candidate did not parse, or the chunk ran out of parse budget first. */
    | { _tag: 'unparseable' }
  /** This reader failed, which says nothing about the chunk. */
    | { _tag: 'reader-error' }

export interface DetectResult {
  isNuxt: boolean
  confidence: number
  packages: DetectedPackage[]
  modules: DetectedModule[]
  signals: DetectionSignal[]
  url: string | null
  finalUrl: string | null
  title: string | null
  rendering: RenderingResult
  hosting: HostingResult | null
  routes: NuxtRouteTable | null
  cache: DetectCacheState | null
  incomplete: boolean
  errors: string[]
}

export interface DetectCacheState {
  key: string
  hit: boolean
  age: number | null
}

export interface DetectCacheArtifact {
  version: 3
  createdAt: number
  result: DetectResult
}

export type RenderingMode = 'ssr' | 'ssg' | 'spa' | 'unknown'

export interface RenderingSignal {
  mode: Exclude<RenderingMode, 'unknown'>
  confidence: number
  source: DetectionSource
  signal: string
}

export interface RenderingResult {
  mode: RenderingMode
  confidence: number
  signals: RenderingSignal[]
}

export interface HostingProviderSignal {
  provider: string
  confidence: number
  source: 'header' | 'dns' | 'rdap'
  signal: string
}

export interface DomainAgeResult {
  domain: string
  createdAt: string | null
  ageDays: number | null
  registrar: string | null
  nameservers: string[]
}

export interface HostingResult {
  provider: string | null
  confidence: number
  signals: HostingProviderSignal[]
  headers: Record<string, string>
  domainAge: DomainAgeResult | null
}

export interface AdvisoryOptions {
  fetch?: typeof fetch
  token?: string
  userAgent?: string
  timeout?: number
  includePackages?: string[]
  advisoryFetcher?: AdvisoryFetcher
}

export interface AdvisoryPackageResult {
  name: string
  version: string
  versionRange?: string | null
  advisoryCount: number
  skipped: boolean
  reason?: string
}

export interface AdvisoryMatch {
  packageName: string
  version: string | null
  versionRange: string | null
  matchType: 'exact' | 'possible'
  ghsaId: string
  severity: string
  summary: string
  url: string
  vulnerableVersionRange: string
  firstPatchedVersion: string | null
  publishedAt: string | null
  updatedAt: string | null
}

export interface AdvisoryResult {
  matches: AdvisoryMatch[]
  packages: AdvisoryPackageResult[]
  source: 'github' | 'custom'
  updatedAt: string | null
  incomplete: boolean
  errors: string[]
}

export interface GithubAdvisoryPackage {
  ecosystem: string
  name: string
}

export interface GithubAdvisoryVulnerability {
  package: GithubAdvisoryPackage
  vulnerable_version_range: string
  first_patched_version: string | null | { identifier?: string } | { version?: string }
}

export interface GithubAdvisory {
  ghsa_id: string
  html_url: string
  severity: string
  summary: string
  published_at: string | null
  updated_at: string | null
  vulnerabilities: GithubAdvisoryVulnerability[]
}

export type AdvisoryFetcher = (packageName: string, options: AdvisoryOptions) => Promise<GithubAdvisory[]>
