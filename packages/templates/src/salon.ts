import { DEMO, asset, businessFields, propPath, section } from './helpers';
import type { TemplateDefinition } from './types';

/**
 * Salon (hair, skin, make-up): light blush with deep green, for women's, men's and unisex salons. Two pages: the second
 * is the price list. It looks finished without any photo; the gallery is there but hidden until there are photos.
 */
const home = [
  section(
    'hero',
    'hero',
    'centered',
    {
      headline: 'Look good, feel at home',
      subheadline:
        'Hair, skin and make-up by a team that listens first. Tell us the day and time, and your chair is ready when you walk in.',
      primaryCta: { label: 'Book on WhatsApp', action: 'whatsapp' },
      secondaryCta: { label: 'See prices', action: 'link', target: '/prices' },
    },
    { style: { paddingY: 'xl', bg: 'surface' } },
  ),
  section(
    'numbers',
    'stats',
    'row',
    {
      items: [
        { value: '9', label: 'Years in the neighbourhood' },
        { value: '8', label: 'Trained stylists' },
        { value: '400+', label: 'Brides made ready' },
        { value: '4.8', label: 'Average rating' },
      ],
    },
    { style: { paddingY: 'md' }, motion: { enter: 'fade-up' } },
  ),
  section(
    'services',
    'services',
    'icon-grid',
    {
      heading: 'What we do',
      intro: 'For women, men and children. The full price list is on its own page.',
      items: [
        {
          title: 'Haircut and styling',
          description: 'A cut that suits your face and is easy to keep at home.',
          price: 'From ₹300',
          icon: 'scissors',
        },
        {
          title: 'Colour and highlights',
          description: 'Root touch-up to full colour, with a patch test first.',
          price: 'From ₹1,200',
          icon: 'sparkles',
        },
        {
          title: 'Hair spa and treatments',
          description: 'Care for dry, damaged or frizzy hair.',
          price: 'From ₹800',
          icon: 'heart',
        },
        {
          title: 'Facials and clean-up',
          description: 'Chosen for your skin type, never a fixed routine.',
          price: 'From ₹600',
          icon: 'star',
        },
        {
          title: 'Nails, waxing and threading',
          description: 'Quick, careful and with fresh tools for every guest.',
          price: 'From ₹50',
          icon: 'shield',
        },
        {
          title: 'Bridal and party make-up',
          description: 'With a trial before the day, at the salon or at your home.',
          price: 'From ₹2,500',
          icon: 'gift',
        },
      ],
    },
    { motion: { enter: 'fade-up' } },
  ),
  section(
    'about',
    'about',
    'text-only',
    {
      heading: 'A salon where nobody rushes you',
      body: [
        {
          type: 'text',
          text: 'Every visit starts with a short talk: what you like, what you do not, and how much time you have. Then we tell you the price, and only then do we begin.',
        },
      ],
      highlights: [
        'The price is told before we start',
        'Fresh towels and clean tools for every guest',
        'A separate room for skin care and waxing',
      ],
    },
    { style: { bg: 'surface' }, motion: { enter: 'fade-up' } },
  ),
  section(
    'packages',
    'pricing',
    'tiers',
    {
      heading: 'Packages guests ask for',
      intro: 'Everything can be changed to suit you. Ask us on WhatsApp.',
      tiers: [
        {
          name: 'Self-care day',
          price: '₹1,699',
          period: 'visit',
          features: ['Haircut and blow-dry', 'Hair spa', 'Clean-up', 'Threading'],
          cta: { label: 'Ask about this', action: 'whatsapp' },
        },
        {
          name: 'Bridal',
          price: '₹14,999',
          period: 'bride',
          features: ['Trial before the day', 'Make-up and hairstyle', 'Saree or dupatta draping', 'Facial'],
          highlighted: true,
          cta: { label: 'Ask about bridal', action: 'whatsapp' },
        },
        {
          name: 'Party ready',
          price: '₹2,999',
          period: 'person',
          features: ['Party make-up', 'Hairstyle', 'Nail polish'],
          cta: { label: 'Ask about this', action: 'whatsapp' },
        },
      ],
    },
    { motion: { enter: 'fade-up' } },
  ),
  // Hidden until the salon has photos: empty boxes would be the first thing a visitor sees.
  section(
    'work',
    'gallery',
    'grid',
    {
      heading: 'Our work',
      images: Array.from({ length: 6 }, (_, i) => asset(`salon-photo-${i + 1}`, `Our work, photo ${i + 1}`)),
    },
    { visible: false, motion: { enter: 'fade-in' } },
  ),
  section(
    'team',
    'team',
    'cards',
    {
      heading: 'The people behind the chair',
      members: [
        {
          name: 'Sana Kulkarni',
          role: 'Founder, hair and bridal',
          bio: 'Cuts, colour and calm brides since the first day of the salon.',
        },
        {
          name: 'Rohit Pawar',
          role: "Men's hair and beard",
          bio: 'Clean fades, classic cuts and honest advice on what will suit you.',
        },
        {
          name: 'Anita Joseph',
          role: 'Skin and nails',
          bio: 'Looks at your skin first and suggests a facial second.',
        },
      ],
    },
    { style: { bg: 'surface' }, motion: { enter: 'fade-up' } },
  ),
  section(
    'reviews',
    'testimonials',
    'cards',
    {
      heading: 'What guests say',
      items: [
        {
          quote:
            'They asked how I wash and dry my hair at home before cutting it. First haircut in years that still looks good a month later.',
          author: 'Priya D.',
          role: 'Haircut and colour',
          rating: 5,
        },
        {
          quote:
            'My make-up lasted through the whole wedding, and the trial took away all my worry. My mother and sister went to them too.',
          author: 'Nisha R.',
          role: 'Bridal',
          rating: 5,
        },
        {
          quote:
            'I message on WhatsApp, get a time, and do not have to wait. That is why I keep coming back.',
          author: 'Imran S.',
          role: 'Haircut and beard',
          rating: 5,
        },
      ],
    },
    { motion: { enter: 'fade-up' } },
  ),
  section(
    'book',
    'cta-banner',
    'solid',
    {
      headline: 'Your chair is waiting',
      subheadline: 'Send us the service, the day and the time. We confirm on WhatsApp.',
      cta: { label: 'Book on WhatsApp', action: 'whatsapp' },
    },
    { style: { paddingY: 'md', bg: 'primary' } },
  ),
  section('contact', 'contact', 'form-map', {
    heading: 'Visit or message us',
    intro: 'Walk-ins are welcome; with a booking you do not wait.',
    fields: ['name', 'phone', 'service', 'date', 'message'],
    showMap: true,
  }),
];

const prices = [
  section(
    'hair',
    'pricing',
    'table',
    {
      itemLabel: 'Service',
      heading: 'Services and prices',
      intro: 'Prices for long or very thick hair can be higher. We tell you the exact price before we start.',
      tiers: [
        { name: "Women's haircut", price: '₹500', features: ['Wash, cut and blow-dry'] },
        { name: "Men's haircut", price: '₹300', features: ['Cut and wash'] },
        { name: 'Beard trim and shape', price: '₹150', features: ['Trim and hot towel'] },
        { name: 'Root touch-up', price: '₹1,200', features: ['Patch test, colour and wash'] },
        { name: 'Full colour', price: 'From ₹2,800', features: ['Patch test, colour and blow-dry'] },
        { name: 'Hair spa', price: 'From ₹800', features: ['Massage, mask and steam'] },
      ],
    },
    { style: { paddingY: 'xl' } },
  ),
  section(
    'skin',
    'pricing',
    'table',
    {
      itemLabel: 'Service',
      heading: 'Skin and nails',
      tiers: [
        { name: 'Clean-up', price: '₹600', features: ['30 minutes'] },
        { name: 'Facial', price: 'From ₹1,200', features: ['60 minutes, chosen for your skin type'] },
        { name: 'Threading', price: 'From ₹50', features: ['Eyebrows, upper lip or full face'] },
        { name: 'Waxing', price: 'From ₹350', features: ['Arms, legs or full body'] },
        { name: 'Manicure', price: '₹500', features: ['Shape, massage and polish'] },
        { name: 'Pedicure', price: '₹700', features: ['Soak, scrub and polish'] },
      ],
    },
    { style: { bg: 'surface' } },
  ),
  section('makeup', 'pricing', 'table', {
    itemLabel: 'Service',
    heading: 'Make-up',
    tiers: [
      { name: 'Party make-up', price: 'From ₹2,500', features: ['Make-up and a simple hairstyle'] },
      { name: 'Engagement', price: 'From ₹6,999', features: ['Make-up, hairstyle and draping'] },
      { name: 'Bridal', price: 'From ₹14,999', features: ['Trial, make-up, hairstyle and draping'] },
    ],
  }),
  section(
    'questions',
    'faq',
    'accordion',
    {
      heading: 'Before you visit',
      items: [
        {
          question: 'Do I need an appointment?',
          answer: [
            {
              type: 'text',
              text: 'Walk-ins are welcome. With a booking your time is kept, which helps on weekends and before festivals.',
            },
          ],
        },
        {
          question: 'Can I change or cancel my booking?',
          answer: [
            { type: 'text', text: 'Yes, at no charge. Please message us a few hours before your time.' },
          ],
        },
        {
          question: 'I have sensitive skin. What should I do?',
          answer: [
            {
              type: 'text',
              text: 'Tell us before we start. We do a small patch test for colour and choose products to suit you.',
            },
          ],
        },
        {
          question: 'Do you come home for weddings?',
          answer: [
            {
              type: 'text',
              text: 'Yes, for bridal and family make-up. Share the date and place and we will tell you the price.',
            },
          ],
        },
      ],
    },
    { style: { bg: 'surface' } },
  ),
  section(
    'prices-book',
    'cta-banner',
    'split',
    {
      headline: 'Found what you need?',
      subheadline: 'Send us the service, the day and the time.',
      cta: { label: 'Book on WhatsApp', action: 'whatsapp' },
    },
    { style: { paddingY: 'md' } },
  ),
];

const pages = [
  {
    id: 'home',
    path: '/',
    title: 'Home',
    seo: {
      title: 'Fern & Blush Salon | Hair, skin and make-up',
      description: 'Haircuts, colour, facials, nails and bridal make-up. Book your time on WhatsApp.',
      noindex: false,
    },
    sections: home,
  },
  {
    id: 'prices',
    path: '/prices',
    title: 'Services and prices',
    seo: {
      title: 'Services and prices | Fern & Blush Salon',
      description: 'Prices for haircuts, colour, hair spa, facials, nails, waxing and make-up.',
      noindex: false,
    },
    sections: prices,
  },
];

const priceFields = [
  { key: 'name', label: 'Service', kind: 'text' as const, required: true, maxLength: 120 },
  { key: 'price', label: 'Price', kind: 'text' as const, required: true, maxLength: 120 },
];

export const salon: TemplateDefinition = {
  id: 'salon-glow',
  version: 1,
  name: 'Salon Glow',
  category: 'salon',
  description:
    'A light, calm two-page site for hair and beauty salons with packages, a full price list and appointment booking on WhatsApp. Looks complete without photos.',
  tags: ['light', 'calm', 'two-page', 'price-list', 'booking'],
  config: {
    schemaVersion: '1.0',
    business: {
      name: 'Fern & Blush Salon',
      category: 'salon',
      language: 'en',
      logo: asset('salon-logo', 'Fern & Blush Salon logo'),
      tagline: 'Hair, skin and make-up for everyone',
      phone: DEMO.phone,
      whatsapp: DEMO.whatsapp,
      email: DEMO.email,
      address: {
        line1: '14 Garden Lane',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        country: 'IN',
      },
      hours: [
        { days: ['tue', 'wed', 'thu', 'fri'], open: '10:00', close: '20:00' },
        { days: ['sat', 'sun'], open: '09:00', close: '21:00' },
      ],
      social: { instagram: '', facebook: '', youtube: '' },
    },
    theme: {
      colors: {
        primary: '#1F5C4D',
        secondary: '#12352C',
        accent: '#A34A28',
        background: '#FFFAF8',
        surface: '#FBECE6',
        text: '#1C2B27',
      },
      typography: { heading: 'Hind', body: 'Hind', scale: 'comfortable' },
      radius: 'xl',
      spacing: 'regular',
      buttons: { style: 'solid', shape: 'pill', hover: 'darken' },
      motion: { preset: 'subtle', reducedMotionRespected: true },
    },
    pages,
    navigation: {
      items: [
        { label: 'Services', target: '/#services' },
        { label: 'Prices', target: '/prices' },
        { label: 'Team', target: '/#team' },
        { label: 'Contact', target: '/#contact' },
      ],
      cta: { label: 'Book now', action: 'whatsapp' },
    },
    footer: { variant: 'columns', showPlatformBadge: true, floatingAction: 'both' },
    integrations: {},
  },
  manifest: {
    fields: [
      ...businessFields(),
      {
        key: 'headline',
        label: 'Main headline',
        kind: 'text',
        path: propPath(pages, 0, 'hero', 'headline'),
        required: true,
        maxLength: 120,
        help: 'The first thing visitors read.',
      },
      {
        key: 'intro',
        label: 'Short introduction',
        kind: 'longtext',
        path: propPath(pages, 0, 'hero', 'subheadline'),
        required: false,
        maxLength: 600,
      },
      {
        key: 'services',
        label: 'Services you offer',
        kind: 'list',
        path: propPath(pages, 0, 'services', 'items'),
        required: true,
        maxItems: 9,
        itemFields: [
          { key: 'title', label: 'Service', kind: 'text', required: true, maxLength: 120 },
          { key: 'description', label: 'Details', kind: 'longtext', required: false, maxLength: 600 },
          { key: 'price', label: 'Starting price', kind: 'text', required: false, maxLength: 120 },
        ],
      },
      {
        key: 'packages',
        label: 'Packages',
        kind: 'list',
        path: propPath(pages, 0, 'packages', 'tiers'),
        required: false,
        maxItems: 3,
        itemFields: [
          { key: 'name', label: 'Package name', kind: 'text', required: true, maxLength: 120 },
          { key: 'price', label: 'Price', kind: 'text', required: true, maxLength: 120 },
        ],
      },
      {
        key: 'hair-prices',
        label: 'Price list: hair',
        kind: 'list',
        path: propPath(pages, 1, 'hair', 'tiers'),
        required: true,
        maxItems: 6,
        itemFields: priceFields,
      },
      {
        key: 'skin-prices',
        label: 'Price list: skin and nails',
        kind: 'list',
        path: propPath(pages, 1, 'skin', 'tiers'),
        required: false,
        maxItems: 6,
        itemFields: priceFields,
      },
      {
        key: 'makeup-prices',
        label: 'Price list: make-up',
        kind: 'list',
        path: propPath(pages, 1, 'makeup', 'tiers'),
        required: false,
        maxItems: 6,
        itemFields: priceFields,
      },
      {
        key: 'team',
        label: 'Your team',
        kind: 'list',
        path: propPath(pages, 0, 'team', 'members'),
        required: false,
        maxItems: 6,
        itemFields: [
          { key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 120 },
          { key: 'role', label: 'What they do', kind: 'text', required: true, maxLength: 120 },
          { key: 'bio', label: 'About them', kind: 'longtext', required: false, maxLength: 600 },
        ],
      },
      {
        key: 'work-photos',
        label: 'Photos of your work',
        kind: 'images',
        path: propPath(pages, 0, 'work', 'images'),
        required: false,
        maxItems: 12,
        help: 'Shown when the "Our work" section is turned on in the editor.',
      },
      {
        key: 'reviews',
        label: 'Guest reviews',
        kind: 'list',
        path: propPath(pages, 0, 'reviews', 'items'),
        required: false,
        maxItems: 6,
        itemFields: [
          { key: 'quote', label: 'What they said', kind: 'longtext', required: true, maxLength: 600 },
          { key: 'author', label: 'Name', kind: 'text', required: true, maxLength: 120 },
          { key: 'role', label: 'Service', kind: 'text', required: false, maxLength: 120 },
        ],
      },
    ],
  },
};
