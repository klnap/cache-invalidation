import type { StandardSchemaV1 } from '@standard-schema/spec'
import { CacheSchemaError } from './errors.js'

export type StandardSchemaMap = Record<string, StandardSchemaV1>
export type StandardSchemaOutput<TSchema> =
  TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never

export const validateStandardSchema = async <TOutput>(
  schema: StandardSchemaV1<unknown, TOutput>,
  value: unknown,
): Promise<TOutput> => {
  const result = await schema['~standard'].validate(value)
  if (result.issues) throw new CacheSchemaError('Schema validation failed')
  return result.value
}
