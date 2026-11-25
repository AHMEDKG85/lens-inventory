import type { Metadata } from 'next'
import '../src/index.css'

export const metadata: Metadata = {
  title: 'مخزن العدسات — Lens Inventory',
  description: 'نظام لإدارة مخزون العدسات البصرية ومزامنة بياناته.',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <body suppressHydrationWarning>{children}</body>
    </html>
  )
}
