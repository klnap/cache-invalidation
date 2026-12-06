import { PluginDiagnosticError } from './diagnostics.js'
import type { CloudEvent } from '../../core/cloudevents.js'
import type { RevalidationChange } from './lifecycle/types.js'

const eventTypeFor = (change: RevalidationChange): string => `payload.${change.type}.${change.slug}`

export const changesToRevalidationEvents = (
  changes: RevalidationChange[],
  source: string,
  dataschema?: string,
): CloudEvent[] =>
  changes.map((change) => {
    const { before, after } = change
    if (before === undefined || after === undefined) {
      throw new PluginDiagnosticError(
        'Payload revalidation requires known public before and after snapshots',
      )
    }
    return {
      specversion: '1.0',
      id: `rev_${crypto.randomUUID()}`,
      source,
      type: eventTypeFor(change),
      time: new Date().toISOString(),
      datacontenttype: 'application/json',
      ...(dataschema === undefined ? {} : { dataschema }),
      data: {
        operation: change.operation,
        before,
        after,
        ...(change.affected?.length ? { affected: change.affected } : {}),
      },
    }
  })
