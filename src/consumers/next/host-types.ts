export const TAG_SYMBOL: unique symbol = Symbol.for('@klnap/revalidation/tag')
export const PATH_SYMBOL: unique symbol = Symbol.for('@klnap/revalidation/path')
export const PATH_SCOPE_SYMBOL: unique symbol = Symbol.for('@klnap/revalidation/pathScope')

export type TagParamsBag = Record<string, string | undefined>
export type TagTemplate = string
export type PathTemplate = string | readonly [string, 'page' | 'layout']
export type TagBuilder = (params: TagParamsBag) => string

type TemplateParamNames<T extends string> = T extends `${string}[${infer Key}]${infer Rest}`
  ? Key | TemplateParamNames<Rest>
  : never
type TemplateText<T> = T extends readonly [infer TPath extends string, 'page' | 'layout']
  ? TPath
  : T extends string
    ? T
    : never
type TemplateBuilder<T extends string> = string extends T
  ? TagBuilder
  : [TemplateParamNames<T>] extends [never]
    ? () => string
    : (params: { [K in TemplateParamNames<T>]: string }) => string

export type TagDef<
  TId extends string = string,
  TTemplate extends string = string,
> = TemplateBuilder<TTemplate> & { readonly [TAG_SYMBOL]: TId }
export type PathDef<TId extends string = string, TTemplate = string> = (TTemplate extends readonly [
  string,
  'page' | 'layout',
]
  ? () => string
  : TemplateBuilder<TemplateText<TTemplate>>) & {
  readonly [PATH_SYMBOL]: TId
  readonly [PATH_SCOPE_SYMBOL]?: TTemplate extends readonly [string, infer TScope] ? TScope : never
}
export type TagReference<TId extends string = string> = { readonly [TAG_SYMBOL]: TId }
export type PathReference<TId extends string = string> = { readonly [PATH_SYMBOL]: TId }

export type BuiltTags<T extends Record<string, TagTemplate> = Record<string, TagTemplate>> = {
  [K in keyof T]-?: TagDef<K & string, T[K]>
}
export type BuiltPaths<T extends Record<string, PathTemplate> = Record<string, PathTemplate>> = {
  [K in keyof T]-?: PathDef<K & string, T[K]>
}
