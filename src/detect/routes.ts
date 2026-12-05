import type { ArrayExpression, Expression, ObjectExpression, Options, Property, SpreadElement } from 'acorn'
import type { NuxtRouteTable, NuxtRouteTableScan, RouteParam, RouteTableLocales, RouteTemplate, RouteTemplateKind } from '../types.ts'

/** Bump when a change to this reader changes what it returns, so callers storing results can re-read builds. */
export const ROUTE_TABLE_PARSER_VERSION = 1

const MAX_RECORDS = 5_000
const MAX_TEMPLATES = 1_000
const MAX_TEMPLATES_BYTES = 512 * 1024
/** How much source one candidate may span. A candidate cut off at this window reads as `too-large`. */
const MAX_PARSE_WINDOW = 1.5 * 1024 * 1024
/**
 * Work one chunk may cost, counted in parses and in source consumed. A
 * Worker's clock does not advance during synchronous work, so a time budget
 * cannot bound this; counts can.
 */
const MAX_CANDIDATE_PARSES = 32
const MAX_PARSED_BYTES = 3 * 1024 * 1024
/** Nuxt nests one level per directory of `pages/`. Deeper than this is not a route table. */
const MAX_DEPTH = 24
/** Nodes searched for the `import()` that marks a lazy page component. */
const MAX_COMPONENT_NODES = 64

/**
 * Where a route table may start: an array whose first record opens with
 * `name` then `path`, or `path` alone. The name is a literal, `void 0`, or an
 * expression such as `meta?.name` (Nuxt's unnamed nested parents), optionally
 * with a `?? "literal"` fallback, as Nuxt before 3.10 wrote both name and
 * path. Nuxt 4 with rolldown emits backticks, older builds double quotes.
 */
const ANCHOR_RE = /\[\{(?:name:(?:"(?:[^"\\\n]|\\.){0,200}"|'(?:[^'\\\n]|\\.){0,200}'|`(?:[^`\\$\n]|\\.){0,200}`|[^,{}[\]"'`\n]{1,120}(?:\?\?(?:"(?:[^"\\\n]|\\.){0,200}"|'(?:[^'\\\n]|\\.){0,200}'|`(?:[^`\\$\n]|\\.){0,200}`))?),)?path:(?:[\w$.?]{1,60}\?\?)?["'`]/g
/** A `children` list is part of a table, never a table of its own. */
const CHILDREN_KEY_RE = /children:\s*$/
const TRAILING_SLASHES_RE = /\/+$/
const LOCALE_CODE_RE = /^[a-z]{2,8}(?:[-_][a-z\d]{1,8})*$/i
const LOCALE_SEPARATOR = '___'
const DEFAULT_LOCALE_SUFFIX = 'default'
const PARAM_NAME_RE = /\w/
const MODIFIER_RE = /[?+*]/

type Acorn = typeof import('acorn')

interface FlatRecord {
  name: string | null
  path: string
  stub: boolean
  redirect: string | null | undefined
  aliases: string[]
}

interface Walk {
  records: FlatRecord[]
  count: number
  truncated: boolean
  /** Records whose component is a lazy `import()`: what a route table has and a menu config does not. */
  lazyPages: number
}

function propertyKey(prop: Property): string | null {
  if (prop.computed)
    return null
  if (prop.key.type === 'Identifier')
    return prop.key.name
  return prop.key.type === 'Literal' && typeof prop.key.value === 'string' ? prop.key.value : null
}

function properties(node: ObjectExpression): Map<string, Expression> {
  const out = new Map<string, Expression>()
  for (const prop of node.properties) {
    if (prop.type !== 'Property')
      continue
    const key = propertyKey(prop)
    if (key)
      out.set(key, prop.value as Expression)
  }
  return out
}

/** A string the bundle spelled out. A template literal with expressions is not one. */
function literalString(node: Expression | undefined): string | null {
  if (!node)
    return null
  if (node.type === 'Literal')
    return typeof node.value === 'string' ? node.value : null
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? null
  return null
}

/** A literal, or the literal fallback of `meta?.name ?? "index"`, the form Nuxt before 3.10 emits. */
function staticString(node: Expression | undefined): string | null {
  if (node?.type === 'LogicalExpression' && node.operator === '??')
    return literalString(node.right)
  return literalString(node)
}

/** Nuxt code-splits every page: its component is a function that reaches an `import()`. */
function isLazyComponent(node: Expression | undefined): boolean {
  if (node?.type !== 'ArrowFunctionExpression' && node?.type !== 'FunctionExpression')
    return false
  const queue: unknown[] = [node.body]
  for (let seen = 0; queue.length && seen < MAX_COMPONENT_NODES; seen++) {
    const current = queue.shift()
    if (!current || typeof current !== 'object')
      continue
    if ((current as { type?: string }).type === 'ImportExpression')
      return true
    for (const value of Object.values(current)) {
      if (Array.isArray(value))
        queue.push(...value)
      else if (value && typeof value === 'object' && 'type' in value)
        queue.push(value)
    }
  }
  return false
}

function isRecordObject(node: Expression | SpreadElement | null): node is ObjectExpression {
  if (node?.type !== 'ObjectExpression')
    return false
  const props = properties(node)
  return props.has('path') && (props.has('component') || props.has('children') || props.has('redirect'))
}

/** vue-router's rule: an absolute child keeps its path, an empty one serves the parent's URL. */
function joinPath(parent: string | null, child: string): string {
  if (parent === null || child.startsWith('/'))
    return child
  if (child === '')
    return parent || '/'
  return `${parent.replace(TRAILING_SLASHES_RE, '')}/${child}`
}

function walkRecords(elements: ArrayExpression['elements'], parentPath: string | null, walk: Walk, depth: number): void {
  if (depth > MAX_DEPTH) {
    walk.truncated = true
    return
  }
  for (const element of elements) {
    if (walk.truncated)
      return
    if (!isRecordObject(element))
      continue
    const props = properties(element)
    const rawPath = staticString(props.get('path'))
    // A computed path cannot be matched, and neither can anything under it.
    if (rawPath === null)
      continue
    if (++walk.count > MAX_RECORDS) {
      walk.truncated = true
      return
    }
    const path = joinPath(parentPath, rawPath)
    const children = props.get('children')
    const redirectNode = props.get('redirect')
    const aliasNode = props.get('alias')
    const aliasNodes = aliasNode?.type === 'ArrayExpression' ? aliasNode.elements : [aliasNode]
    const aliases = aliasNodes.flatMap((alias) => {
      const value = alias && alias.type !== 'SpreadElement' ? literalString(alias) : null
      return value === null ? [] : [joinPath(parentPath, value)]
    })
    const name = staticString(props.get('name'))
    const hasChildren = children?.type === 'ArrayExpression' && children.elements.length > 0
    const lazy = isLazyComponent(props.get('component'))
    if (lazy)
      walk.lazyPages++
    // `redirect: meta?.redirect` or `void 0` sits on real pages; only a target the bundle spells out makes a redirect record.
    const staticRedirect = redirectNode !== undefined && (literalString(redirectNode) !== null || redirectNode.type === 'ObjectExpression')
    // An unnamed parent is a layout: its URL is served by its `''` child, if any.
    if (name !== null || !hasChildren) {
      // An unnamed leaf without a lazy page is a stub Nuxt adds for a route
      // rule redirect or a prerendered server route, with an empty component.
      const stub = staticRedirect || (!props.has('component') && !hasChildren) || (name === null && !lazy)
      walk.records.push({
        name,
        path,
        stub,
        redirect: stub && redirectNode !== undefined ? literalString(redirectNode) : undefined,
        aliases,
      })
    }
    if (hasChildren)
      walkRecords(children.elements, path, walk, depth + 1)
  }
}

/** Read `:name(regex)modifier` segments. The pattern stays text; it is never compiled. */
export function readRouteParams(path: string): RouteParam[] {
  const params: RouteParam[] = []
  let i = 0
  while (i < path.length) {
    if (path[i] === '\\') {
      i += 2
      continue
    }
    if (path[i] !== ':') {
      i++
      continue
    }
    let j = i + 1
    while (j < path.length && PARAM_NAME_RE.test(path[j]!))
      j++
    const name = path.slice(i + 1, j)
    if (!name) {
      i = j
      continue
    }
    let regex = ''
    if (path[j] === '(') {
      let depth = 1
      let k = j + 1
      while (k < path.length && depth > 0) {
        if (path[k] === '\\')
          k++
        else if (path[k] === '(')
          depth++
        else if (path[k] === ')')
          depth--
        k++
      }
      regex = path.slice(j + 1, k - 1)
      j = k
    }
    const modifier = MODIFIER_RE.test(path[j] ?? '') ? path[j]! : ''
    if (modifier)
      j++
    const kind = (modifier === '*' || modifier === '+') && regex === '.*'
      ? 'catch-all'
      : modifier === '?' ? 'optional' : modifier ? 'repeatable' : 'plain'
    params.push(kind === 'catch-all' || !regex ? { name, kind } : { name, kind, regex })
    i = j
  }
  return params
}

interface LocalisedName {
  base: string
  locale: string
  isDefault: boolean
}

/**
 * `@nuxtjs/i18n` names a route `<name>___<locale>`, and `<name>___<locale>___default`
 * for an unprefixed copy (`prefix_and_default`, `multiDomainLocales`). Only the
 * default separator and suffix are read: a name of any other shape folds into
 * nothing, so a custom `routesNameSeparator` or `defaultLocaleRouteNameSuffix`
 * never folds wrongly.
 */
function splitLocale(name: string): LocalisedName | null {
  const parts = name.split(LOCALE_SEPARATOR)
  const isDefault = parts.length === 3 && parts[2] === DEFAULT_LOCALE_SUFFIX
  if (parts.length !== 2 && !isDefault)
    return null
  const [base, locale] = parts as [string, string]
  if (!base || !LOCALE_CODE_RE.test(locale) || locale === DEFAULT_LOCALE_SUFFIX)
    return null
  return { base, locale, isDefault }
}

function hasLocalePrefix(path: string, locale: string): boolean {
  const lower = path.toLowerCase()
  const prefix = `/${locale.toLowerCase()}`
  return lower === prefix || lower.startsWith(`${prefix}/`)
}

function stripLocalePrefix(path: string, locale: string): string {
  return hasLocalePrefix(path, locale) ? path.slice(locale.length + 1) || '/' : path
}

interface Variant {
  record: FlatRecord
  locale: string | null
  isDefault: boolean
}

/**
 * Only what the table proves. A table without suffixes has no route-level
 * locales, which says nothing about whether the site uses i18n (`no_prefix`).
 */
function inferLocales(groups: Variant[][]): RouteTableLocales | null {
  const variants = groups.flat().filter(variant => variant.locale !== null && !variant.record.stub)
  if (!variants.length)
    return null
  const codes = [...new Set(variants.map(variant => variant.locale!))].sort()
  const prefixedCopies = variants.filter(variant => !variant.isDefault)
  const defaultCopyLocales = [...new Set(variants.filter(variant => variant.isDefault).map(variant => variant.locale!))]
  if (defaultCopyLocales.length) {
    // One locale with both a `___default` copy and a localised one is
    // `prefix_and_default`. `multiDomainLocales` gives several locales
    // unprefixed copies, which does not name one default.
    const [only] = defaultCopyLocales
    return defaultCopyLocales.length === 1 && prefixedCopies.some(variant => variant.locale === only)
      ? { codes, defaultLocale: only!, strategy: 'prefix_and_default' }
      : { codes, defaultLocale: null, strategy: 'unknown' }
  }
  const localised = groups.map(group => group.filter(variant => variant.locale !== null)).filter(group => group.length > 1)
  if (localised.length && localised.every(group => group.every(variant => variant.record.path === group[0]!.record.path)))
    return { codes, defaultLocale: null, strategy: 'per-domain' }
  // `prefix` with `includeUnprefixedFallback` keeps an unsuffixed copy too; it
  // carries no locale, so only the localised copies decide.
  const unprefixed = codes.filter(code => prefixedCopies.some(variant => variant.locale === code && !hasLocalePrefix(variant.record.path, code)))
  if (unprefixed.length === 0)
    return { codes, defaultLocale: null, strategy: 'prefix' }
  if (unprefixed.length === 1)
    return { codes, defaultLocale: unprefixed[0]!, strategy: 'prefix_except_default' }
  return { codes, defaultLocale: null, strategy: 'unknown' }
}

function templateKind(stub: boolean, params: RouteParam[]): RouteTemplateKind {
  if (stub)
    return 'stub'
  if (params.some(param => param.kind === 'catch-all'))
    return 'catch-all'
  return params.length ? 'dynamic' : 'static'
}

/** Code-unit order, so the order does not depend on the runtime's locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function toTemplate(group: Variant[], locales: RouteTableLocales | null): RouteTemplate {
  const canonical = group.find(variant => variant.isDefault)
    ?? group.find(variant => variant.locale !== null && variant.locale === locales?.defaultLocale)
    ?? group[0]!
  const strip = locales && locales.strategy !== 'per-domain' && canonical.locale && !canonical.isDefault
  const path = strip ? stripLocalePrefix(canonical.record.path, canonical.locale!) : canonical.record.path
  const params = readRouteParams(path)
  const template: RouteTemplate = {
    name: canonical.record.name === null ? null : (splitLocale(canonical.record.name)?.base ?? canonical.record.name),
    path,
    kind: templateKind(canonical.record.stub, params),
    params,
  }
  const prefixed = group.filter(variant => variant.locale !== null && !variant.isDefault)
  if (prefixed.length) {
    template.localePaths = Object.fromEntries(prefixed
      .map(variant => [variant.locale!, variant.record.path] as const)
      .sort(([a], [b]) => compareText(a, b)))
  }
  if (canonical.record.aliases.length)
    template.aliases = canonical.record.aliases
  if (canonical.record.redirect !== undefined)
    template.redirect = canonical.record.redirect
  return template
}

/** Fold locale copies into one template per base name, then apply the template and size caps. */
function buildTable(walk: Walk): NuxtRouteTable {
  const encoder = new TextEncoder()
  const groups = new Map<string, Variant[]>()
  for (const record of walk.records) {
    const localised = record.name === null ? null : splitLocale(record.name)
    const key = localised ? `name:${localised.base}` : record.name !== null ? `name:${record.name}` : `path:${record.path}`
    const variant = { record, locale: localised?.locale ?? null, isDefault: localised?.isDefault ?? false }
    const group = groups.get(key)
    if (group)
      group.push(variant)
    else
      groups.set(key, [variant])
  }
  const locales = inferLocales([...groups.values()])
  let truncated = walk.truncated
  // Sorted, so a bundler that reorders records does not change the table's output order.
  let templates = Array.from(groups.values(), group => toTemplate(group, locales))
    .sort((a, b) => compareText(a.path, b.path) || compareText(a.name ?? '', b.name ?? ''))
  if (templates.length > MAX_TEMPLATES) {
    templates = templates.slice(0, MAX_TEMPLATES)
    truncated = true
  }
  let bytes = 2
  const kept: RouteTemplate[] = []
  for (const template of templates) {
    bytes += encoder.encode(JSON.stringify(template)).byteLength + 1
    if (bytes > MAX_TEMPLATES_BYTES) {
      truncated = true
      break
    }
    kept.push(template)
  }
  return { templates: kept, locales, recordCount: Math.min(walk.count, MAX_RECORDS), truncated }
}

interface Candidate {
  walk: Walk
  end: number
}

/** The parser internals `parseExpressionAt` itself calls, which the plugin API relies on too. */
interface ExpressionParser {
  nextToken: () => void
  parseMaybeAssign: () => Expression
}

/**
 * One expression, without a trailing comma operator. `parseExpressionAt`
 * reads `R=[…],x=…` as one sequence, so a minified declaration list after
 * the table would have to parse too; this stops at the table's `]`.
 */
function parseOneExpression(acorn: Acorn, input: string): Expression {
  const ParserClass = acorn.Parser as unknown as new (options: Options, input: string, startPos: number) => ExpressionParser
  const parser = new ParserClass({ ecmaVersion: 'latest', sourceType: 'module' }, input, 0)
  parser.nextToken()
  return parser.parseMaybeAssign()
}

type CandidateParse
  = | { _tag: 'ok', candidate: Candidate | null, consumed: number }
    | { _tag: 'too-large' | 'unparseable', consumed: number }

function parseCandidate(acorn: Acorn, js: string, start: number): CandidateParse {
  const window = js.slice(start, start + MAX_PARSE_WINDOW)
  let node: Expression
  try {
    node = parseOneExpression(acorn, window)
  }
  catch (error) {
    // A syntax error, or a stack overflow on absurd nesting, is an outcome of
    // the chunk. Anything else is a fault of this reader and propagates.
    if (!(error instanceof SyntaxError) && !(error instanceof RangeError))
      throw error
    const raisedAt = (error as { raisedAt?: number }).raisedAt ?? window.length
    // A window cut short reads as too large wherever the parse broke: the cut
    // can land inside a string, which fails at the string's start.
    return { _tag: start + MAX_PARSE_WINDOW < js.length ? 'too-large' : 'unparseable', consumed: raisedAt }
  }
  const consumed = node.end
  if (node.type !== 'ArrayExpression' || !node.elements.length || !node.elements.every(isRecordObject))
    return { _tag: 'ok', candidate: null, consumed }
  // A table's top level is absolute. An array of relative paths is a `children` list, never a table.
  const topPaths = node.elements.map(element => staticString(properties(element as ObjectExpression).get('path')))
  if (topPaths.some(path => path !== null && !path.startsWith('/')))
    return { _tag: 'ok', candidate: null, consumed }
  const walk: Walk = { records: [], count: 0, truncated: false, lazyPages: 0 }
  walkRecords(node.elements, null, walk, 0)
  // A menu or nav config can share the shape; only a route table has lazy page components.
  return { _tag: 'ok', candidate: walk.records.length && walk.lazyPages ? { walk, end: start + consumed } : null, consumed }
}

function scan(acorn: Acorn, js: string): NuxtRouteTableScan {
  ANCHOR_RE.lastIndex = 0
  const starts: number[] = []
  for (let match = ANCHOR_RE.exec(js); match; match = ANCHOR_RE.exec(js)) {
    // A `children` list is read with its parent, or not at all: alone, a list
    // of absolute child paths would pass for a table.
    if (!CHILDREN_KEY_RE.test(js.slice(Math.max(0, match.index - 16), match.index)))
      starts.push(match.index)
  }
  if (!starts.length)
    return { _tag: 'none' }
  let best: Candidate | null = null
  let failure: 'too-large' | 'unparseable' | null = null
  let coveredUntil = -1
  let parses = 0
  let parsedBytes = 0
  for (const start of starts) {
    if (start < coveredUntil)
      continue
    if (parses >= MAX_CANDIDATE_PARSES || parsedBytes >= MAX_PARSED_BYTES) {
      // Out of budget before an answer: a shape this reader does not know.
      failure ??= 'unparseable'
      break
    }
    parses++
    const parsed = parseCandidate(acorn, js, start)
    parsedBytes += parsed.consumed
    if (parsed._tag !== 'ok') {
      failure = failure === 'too-large' ? failure : parsed._tag
      continue
    }
    if (!parsed.candidate)
      continue
    coveredUntil = parsed.candidate.end
    if (!best || parsed.candidate.walk.count > best.walk.count)
      best = parsed.candidate
  }
  if (best)
    return { _tag: 'found', table: buildTable(best.walk) }
  return failure ? { _tag: failure } : { _tag: 'none' }
}

/**
 * Read the vue-router table Nuxt compiles into the app entry. A regex finds
 * where an array of route records may start and acorn parses only that slice;
 * the largest parsed table wins. Never throws: a chunk that is not Nuxt, a
 * shape this reader does not know, or a table past the parse window each
 * answer with a tag, never a wrong table.
 */
export async function scanRoutes(js: string): Promise<NuxtRouteTableScan> {
  try {
    // Loaded on first use so the parser stays out of startup closures when unused.
    const acorn = await import('acorn')
    return scan(acorn, js)
  }
  catch {
    return { _tag: 'reader-error' }
  }
}
