import type { ReactNode } from 'react'

import { Footer } from '../sections/Footer'
import { Nav } from '../sections/Nav'

// Shared layout for every public page: fixed nav, page content, footer.
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Nav />
      <main>{children}</main>
      <Footer />
    </>
  )
}
