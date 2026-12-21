// Temporary page: the immersion test on its own (§128 R1.3). Dev server only: /shell-immersion.html
import { createRoot } from 'react-dom/client'
import { Immersion } from './Immersion'

createRoot(document.getElementById('root') as HTMLElement).render(<Immersion />)
