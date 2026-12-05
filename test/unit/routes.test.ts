import { describe, expect, it, vi } from 'vitest'
import { readRouteParams, ROUTE_TABLE_PARSER_VERSION, scanRoutes } from '../../src/detect/routes.ts'

const lazy = (file: string, quote = '"') => `component:()=>L(()=>import(${quote}./${file}.js${quote}),[],import.meta.url)`

function flatTable(routes: [string, string][]): string {
  return `const Rf=[${routes.map(([name, path]) => `{name:"${name}",path:"${path}",${lazy(name)}}`).join(',')}];`
}

function i18nTable(): string {
  const catalog = (locale: string, parentPath: string) => `{name:pm?.name,path:"${parentPath}",${lazy('catalog')},children:[`
    + `{name:"catalog-sku___${locale}",path:":sku()",meta:m1||{},${lazy('sku')}},`
    + `{name:"catalog___${locale}",path:"",${lazy('catalog-index')}}${
      locale === 'fr' ? `,{name:"catalog-print___fr",path:"/print/:sku(\\\\d+)",${lazy('print')}}` : ''
    }]}`
  const flat = (name: string, paths: Record<string, string>) => Object.entries(paths)
    .map(([locale, path]) => `{name:"${name}___${locale}",path:"${path}",${lazy(name)}}`)
    .join(',')
  return `const pm=null,m1={},Ps={};const Rt=[${[
    catalog('fr', '/catalogue'),
    catalog('en', '/en/catalog'),
    catalog('de', '/de/katalog'),
    flat('index', { fr: '/', en: '/en', de: '/de' }),
    flat('docs-slug', { fr: '/docs/:slug(.*)*', en: '/en/docs/:slug(.*)*', de: '/de/docs/:slug(.*)*' }),
    `{name:void 0,path:"/old-catalogue",component:Ps}`,
  ].join(',')}];export{Rt as r};`
}

describe('scanRoutes', () => {
  it('exports a positive parser version', () => {
    expect(ROUTE_TABLE_PARSER_VERSION).toBeGreaterThanOrEqual(1)
  })

  it('extracts nested routes, params, stubs and prefix_except_default i18n locales', async () => {
    const scan = await scanRoutes(i18nTable())
    expect(scan._tag).toBe('found')
    if (scan._tag !== 'found')
      return

    const { table } = scan
    expect(table.truncated).toBe(false)
    expect(table.recordCount).toBe(17)
    expect(table.locales).toEqual({
      codes: ['de', 'en', 'fr'],
      defaultLocale: 'fr',
      strategy: 'prefix_except_default',
    })
    expect(table.templates).toHaveLength(6)

    const byKey = new Map(table.templates.map(template => [template.name ?? template.path, template]))
    expect(byKey.get('catalog-sku')).toEqual({
      name: 'catalog-sku',
      path: '/catalogue/:sku()',
      kind: 'dynamic',
      params: [{ name: 'sku', kind: 'plain' }],
      localePaths: {
        de: '/de/katalog/:sku()',
        en: '/en/catalog/:sku()',
        fr: '/catalogue/:sku()',
      },
    })
    expect(byKey.get('catalog')).toMatchObject({ path: '/catalogue', kind: 'static' })
    expect(byKey.get('catalog-print')).toMatchObject({
      path: '/print/:sku(\\d+)',
      kind: 'dynamic',
      params: [{ name: 'sku', kind: 'plain', regex: '\\d+' }],
    })
    expect(byKey.get('docs-slug')).toMatchObject({
      path: '/docs/:slug(.*)*',
      kind: 'catch-all',
      params: [{ name: 'slug', kind: 'catch-all' }],
    })
    expect(byKey.get('index')).toMatchObject({
      path: '/',
      kind: 'static',
      localePaths: { de: '/de', en: '/en', fr: '/' },
    })
    expect(byKey.get('/old-catalogue')).toMatchObject({
      name: null,
      path: '/old-catalogue',
      kind: 'stub',
      params: [],
    })
  })

  it('reads Nuxt 4 rolldown backtick literals without i18n', async () => {
    const js = `const Rb=[{name:\`about\`,path:\`/about\`,${lazy('about', '`')}},{name:\`posts-id\`,path:\`/posts/:id()\`,${lazy('post', '`')}},{name:\`index\`,path:\`/\`,${lazy('index', '`')}}];`
    const scan = await scanRoutes(js)
    expect(scan._tag).toBe('found')
    if (scan._tag !== 'found')
      return

    expect(scan.table.locales).toBeNull()
    expect(scan.table.recordCount).toBe(3)
    expect(scan.table.templates.map(template => [template.path, template.kind])).toEqual([
      ['/', 'static'],
      ['/about', 'static'],
      ['/posts/:id()', 'dynamic'],
    ])
  })

  it('infers prefix_and_default, prefix, per-domain, and unknown i18n strategies', async () => {
    const pad = await scanRoutes(flatTable([
      ['index___en___default', '/'],
      ['index___en', '/en'],
      ['index___fr', '/fr'],
      ['about___en___default', '/about'],
      ['about___en', '/en/about'],
      ['about___fr', '/fr/a-propos'],
    ]))
    expect(pad._tag).toBe('found')
    if (pad._tag === 'found') {
      expect(pad.table.locales).toEqual({ codes: ['en', 'fr'], defaultLocale: 'en', strategy: 'prefix_and_default' })
      expect(pad.table.templates.map(template => [template.name, template.path, template.localePaths])).toEqual([
        ['index', '/', { en: '/en', fr: '/fr' }],
        ['about', '/about', { en: '/en/about', fr: '/fr/a-propos' }],
      ])
    }

    const prefixWithFallback = await scanRoutes(flatTable([
      ['index___en', '/en'],
      ['index___fr', '/fr'],
      ['index', '/'],
      ['post-id___en', '/en/post/:id()'],
      ['post-id___fr', '/fr/post/:id()'],
      ['post-id', '/post/:id()'],
    ]))
    expect(prefixWithFallback._tag).toBe('found')
    if (prefixWithFallback._tag === 'found') {
      expect(prefixWithFallback.table.locales).toEqual({ codes: ['en', 'fr'], defaultLocale: null, strategy: 'prefix' })
      expect(prefixWithFallback.table.templates.map(template => [template.name, template.path])).toEqual([
        ['index', '/'],
        ['post-id', '/post/:id()'],
      ])
    }

    const perDomain = await scanRoutes(flatTable([
      ['index___en', '/'],
      ['index___fr', '/'],
      ['about___en', '/about'],
      ['about___fr', '/about'],
    ]))
    expect(perDomain._tag).toBe('found')
    if (perDomain._tag === 'found') {
      expect(perDomain.table.locales).toEqual({ codes: ['en', 'fr'], defaultLocale: null, strategy: 'per-domain' })
    }

    const multiDomain = await scanRoutes(flatTable([
      ['index___en___default', '/'],
      ['index___fr___default', '/'],
      ['index___en', '/en'],
      ['index___fr', '/fr'],
    ]))
    expect(multiDomain._tag).toBe('found')
    if (multiDomain._tag === 'found') {
      expect(multiDomain.table.locales).toEqual({ codes: ['en', 'fr'], defaultLocale: null, strategy: 'unknown' })
    }
  })

  it('reads Nuxt <3.10 fallback literals, aliases and static redirects', async () => {
    const meta = (page: string) => `meta:${page}||{},redirect:${page}?.redirect`
    const js = `const a=null,b=null;const Ro=[`
      + `{name:a?.name??"index",path:a?.path??"/",alias:["/home","/start"],${meta('a')},${lazy('index')}},`
      + `{name:b?.name??"posts-id",path:b?.path??"/posts/:id()",alias:b?.alias||[],${meta('b')},${lazy('post')}},`
      + `{path:"/legacy",redirect:"/posts"}`
      + `];`

    const scan = await scanRoutes(js)
    expect(scan._tag).toBe('found')
    if (scan._tag !== 'found')
      return

    expect(scan.table.templates).toEqual([
      { name: 'index', path: '/', kind: 'static', params: [], aliases: ['/home', '/start'] },
      { name: null, path: '/legacy', kind: 'stub', params: [], redirect: '/posts' },
      { name: 'posts-id', path: '/posts/:id()', kind: 'dynamic', params: [{ name: 'id', kind: 'plain' }] },
    ])
  })

  it('ignores lookalike nav configs and does not promote children arrays to top-level tables', async () => {
    const menu = 'const Nav=[{name:"Docs",path:"/docs",children:[{name:"Intro",path:"/docs/intro"}]},{name:"Blog",path:"/blog",children:[]}];'
    expect(await scanRoutes(menu)).toEqual({ _tag: 'none' })

    const spread = `const Rs=[...extra,{name:"shop",path:"/shop",${lazy('shop')},children:[{name:"shop-print",path:"/print/:sku()",${lazy('print')}}]}];`
    expect(await scanRoutes(spread)).toEqual({ _tag: 'none' })
  })

  it('returns none when no route anchor is present and reader-error when acorn fails', async () => {
    expect(await scanRoutes('console.log("hello")')).toEqual({ _tag: 'none' })

    vi.doMock('acorn', () => ({ Parser: class {} }))
    try {
      const scan = await scanRoutes(flatTable([['index', '/']]))
      expect(scan).toEqual({ _tag: 'reader-error' })
    }
    finally {
      vi.doUnmock('acorn')
    }
  })
})

describe('readRouteParams', () => {
  it('parses plain, optional, repeatable, catch-all and custom regex params', () => {
    expect(readRouteParams('/users/:id')).toEqual([{ name: 'id', kind: 'plain' }])
    expect(readRouteParams('/users/:id?')).toEqual([{ name: 'id', kind: 'optional' }])
    expect(readRouteParams('/files/:parts+')).toEqual([{ name: 'parts', kind: 'repeatable' }])
    expect(readRouteParams('/docs/:slug(.*)*')).toEqual([{ name: 'slug', kind: 'catch-all' }])
    expect(readRouteParams('/orders/:id(\\d{1,6})')).toEqual([{ name: 'id', kind: 'plain', regex: '\\d{1,6}' }])
    expect(readRouteParams('/a/\\:literal/:slug((?:foo|bar))?')).toEqual([{ name: 'slug', kind: 'optional', regex: '(?:foo|bar)' }])
  })
})
