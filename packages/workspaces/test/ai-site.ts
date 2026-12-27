import type { SiteConfig } from '@platform/schema';

/** A small site for the AI suites. */
export const site = {
  schemaVersion: '1.0',
  business: {
    name: 'Gupta Sweets',
    category: 'generic',
    phone: '+919800000000',
    address: { line1: '1 Main Road', city: 'Indore', state: 'MP', postalCode: '452001', country: 'IN' },
  },
  theme: {
    colors: {
      primary: '#E11D2E',
      secondary: '#111827',
      accent: '#FACC15',
      background: '#0B0B0F',
      surface: '#15151C',
      text: '#F9FAFB',
    },
    typography: { heading: 'Poppins', body: 'Inter', scale: 'comfortable' },
    radius: 'lg',
    spacing: 'regular',
    buttons: { style: 'solid', shape: 'pill', hover: 'lift' },
    motion: { preset: 'subtle', reducedMotionRespected: true },
  },
  pages: [{ id: 'home', path: '/', title: 'Home', sections: [] }],
  navigation: { items: [{ label: 'Home', target: '/' }] },
  footer: { variant: 'simple', showPlatformBadge: true, floatingAction: 'none' },
  integrations: { analyticsId: null, metaPixelId: null, chatbot: { enabled: false } },
} as unknown as SiteConfig;
