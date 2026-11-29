export const TAG_SYMBOL: unique symbol = Symbol.for('@klnap/cache-invalidation/tag')
export const PATH_SYMBOL: unique symbol = Symbol.for('@klnap/cache-invalidation/path')
export const PATH_SCOPE_SYMBOL: unique symbol = Symbol.for('@klnap/cache-invalidation/pathScope')

export type TagParamsBag = Record<string, string | undefined>
export type TagTemplate = string
export type PathTemplate = string | readonly [string, 'page' | 'layout']
export type TagDeclaration = TagTemplate | TagDeclarations
export interface TagDeclarations {
  readonly [key: string]: TagDeclaration
}
export type PathDeclaration = PathTemplate | PathDeclarations
export interface PathDeclarations {
  readonly [key: string]: PathDeclaration
}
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

type JoinId<TPrefix extends string, TKey extends string> = TPrefix extends ''
  ? TKey
  : `${TPrefix}.${TKey}`

export type BuiltTags<T extends TagDeclarations = TagDeclarations, TPrefix extends string = ''> = {
  [K in keyof T]-?: T[K] extends string
    ? TagDef<JoinId<TPrefix, K & string>, T[K]>
    : T[K] extends TagDeclarations
      ? BuiltTags<T[K], JoinId<TPrefix, K & string>>
      : never
}
export type BuiltPaths<
  T extends PathDeclarations = PathDeclarations,
  TPrefix extends string = '',
> = {
  [K in keyof T]-?: T[K] extends PathTemplate
    ? PathDef<JoinId<TPrefix, K & string>, T[K]>
    : T[K] extends PathDeclarations
      ? BuiltPaths<T[K], JoinId<TPrefix, K & string>>
      : never
}
