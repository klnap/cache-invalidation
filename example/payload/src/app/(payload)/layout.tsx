import config from '@payload-config'
import '@payloadcms/next/css'
import { handleServerFunctions, RootLayout } from '@payloadcms/next/layouts'
import type { ReactNode } from 'react'
import { importMap } from './admin/importMap.js'

const serverFunction = async (args: Record<string, unknown>) => {
  'use server'
  return handleServerFunctions({ ...args, config, importMap } as never)
}

export default function PayloadLayout({ children }: { children: ReactNode }) {
  return (
    <RootLayout config={config} importMap={importMap} serverFunction={serverFunction as never}>
      {children}
    </RootLayout>
  )
}
