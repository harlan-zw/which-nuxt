// Pure scanners for callers that already hold the HTML or JavaScript, such as a crawler.
// They make no network requests.
export { readNuxtBaseUrl, scanHtml } from './detect/html.ts'
export type { HtmlScanOptions, HtmlScanResult } from './detect/html.ts'
export { scanJs } from './detect/js.ts'
export type { JsScanOptions } from './detect/js.ts'
export { readRouteParams, ROUTE_TABLE_PARSER_VERSION, scanRoutes } from './detect/routes.ts'
export type {
  NuxtRouteTable,
  NuxtRouteTableScan,
  RouteParam,
  RouteParamKind,
  RouteTableLocales,
  RouteTableLocaleStrategy,
  RouteTemplate,
  RouteTemplateKind,
} from './types.ts'
