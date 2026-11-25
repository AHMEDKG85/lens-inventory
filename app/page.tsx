'use client'

import dynamic from 'next/dynamic'
import { ErrorBoundary } from '@/src/components/ErrorBoundary'

const LensInventory = dynamic(() => import('@/src/App'), { ssr: false })

export default function Page() {
  return (
    <ErrorBoundary>
      <LensInventory />
    </ErrorBoundary>
  )
}
