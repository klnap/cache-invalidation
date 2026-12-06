/** @type {import('dependency-cruiser').IConfiguration} */
const config = {
  forbidden: [
    {
      name: 'integrations-no-core-barrel-imports',
      severity: 'error',
      comment: 'internal integrations import core leaf modules; core/index.ts is the public barrel',
      from: { path: '^src/(producers|consumers|webhooks)/' },
      to: { path: '^src/core/index\\.ts$' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'core-only-core',
      severity: 'error',
      comment: 'core is framework-independent and imports nothing outside core',
      from: { path: '^src/core/' },
      to: { path: '^src/', pathNot: ['^src/core/'] },
    },
    {
      name: 'core-no-forbidden-npm',
      severity: 'error',
      comment: 'core may not depend on payload or next',
      from: { path: '^src/core/' },
      to: {
        dependencyTypes: ['npm'],
        path: '(^|/)node_modules/(payload|next)(/|$)',
      },
    },
    {
      name: 'webhooks-boundary',
      severity: 'error',
      comment: 'webhook transport imports core and the consumer contract types only',
      from: { path: '^src/webhooks/' },
      to: {
        path: '^src/',
        pathNot: ['^src/core/', '^src/webhooks/', '^src/consumers/types\\.ts$'],
      },
    },
    {
      name: 'webhooks-no-framework-npm',
      severity: 'error',
      from: { path: '^src/webhooks/' },
      to: {
        dependencyTypes: ['npm'],
        path: '(^|/)node_modules/(payload|next)(/|$)',
      },
    },
    {
      name: 'consumers-generic-boundary',
      severity: 'error',
      comment: 'the generic consumer engine needs neither HTTP nor a framework',
      from: { path: '^src/consumers/', pathNot: '^src/consumers/next/' },
      to: {
        path: '^src/',
        pathNot: ['^src/core/', '^src/consumers/', '^src/consumers/next/'],
      },
    },
    {
      name: 'consumers-generic-not-next',
      severity: 'error',
      from: { path: '^src/consumers/', pathNot: '^src/consumers/next/' },
      to: { path: '^src/consumers/next/' },
    },
    {
      name: 'consumers-generic-no-framework-npm',
      severity: 'error',
      from: { path: '^src/consumers/', pathNot: '^src/consumers/next/' },
      to: {
        dependencyTypes: ['npm'],
        path: '(^|/)node_modules/(payload|next)(/|$)',
      },
    },
    {
      name: 'consumers-next-boundary',
      severity: 'error',
      comment: 'the Next.js consumer composes core, the generic engine and the webhook transport',
      from: { path: '^src/consumers/next/' },
      to: {
        path: '^src/',
        pathNot: ['^src/core/', '^src/consumers/', '^src/webhooks/'],
      },
    },
    {
      name: 'consumers-next-no-payload',
      severity: 'error',
      from: { path: '^src/consumers/next/' },
      to: {
        dependencyTypes: ['npm'],
        path: '(^|/)node_modules/payload(/|$)',
      },
    },
    {
      name: 'producers-boundary',
      severity: 'error',
      comment: 'producers import core and the native webhook dispatcher',
      from: { path: '^src/producers/' },
      to: {
        path: '^src/',
        pathNot: ['^src/core/', '^src/producers/', '^src/webhooks/'],
      },
    },
    {
      name: 'producers-no-next',
      severity: 'error',
      from: { path: '^src/producers/' },
      to: {
        dependencyTypes: ['npm'],
        path: '(^|/)node_modules/next(/|$)',
      },
    },
    {
      name: 'media-not-to-lifecycle-except-helpers',
      severity: 'error',
      from: { path: '^src/producers/payload/media/' },
      to: {
        path: '^src/producers/payload/lifecycle/',
        pathNot: ['^src/producers/payload/lifecycle/helpers\\.ts$'],
      },
    },
  ],
  options: {
    exclude: { path: '\\.(?:test|spec)\\.tsx?$' },
    doNotFollow: { path: 'node_modules' },
    parser: 'swc',
    tsConfig: { fileName: 'tsconfig.json' },
  },
}

export default config
