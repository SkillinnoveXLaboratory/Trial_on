const U = id => `https://images.unsplash.com/photo-${id}`

export const DEMO_USER = { name: 'Aarav Mehta', email: 'demo@drape.app', password: 'demo1234' }

export const PHOTOS = {
  avatar: `${U('1535713875002-d1d0cf377fde')}?auto=format&fit=crop&w=160&h=160&q=80`,
  hero: `${U('1586790170083-2f9ceadc732d')}?auto=format&fit=crop&w=700&q=80`,
  // demo customer photo (plain wall, front-facing), used when no camera is available
  demoPerson: `${U('1586790170083-2f9ceadc732d')}?auto=format&fit=crop&w=900&h=1200&q=85`,
}

export const CATEGORIES = ['All', 'Shirts', 'Tees', 'Outerwear', 'Formal', 'Women']

export const GARMENTS = [
  { id: 'chambray-dot', name: 'Chambray Dot Shirt', brand: 'Drape Basics', cat: 'Shirts', type: 'shirt', price: 1499, color: '#5b6f8c', tag: 'New', img: '1596755094514-f87e34085b2c' },
  { id: 'white-oxford', name: 'Classic White Oxford', brand: 'Drape Formal', cat: 'Shirts', type: 'shirt', price: 1799, color: '#f4f4f2', img: '1598033129183-c4f50c736f10' },
  { id: 'mustard-flannel', name: 'Mustard Check Flannel', brand: 'Northwood', cat: 'Shirts', type: 'shirt', price: 1699, color: '#b8902f', tag: 'Trending', img: '1607345366928-199ea26cfe3e' },
  { id: 'noir-tee', name: 'Noir Graphic Tee', brand: 'Street Lab', cat: 'Tees', type: 't-shirt', price: 799, color: '#111111', img: '1583743814966-8936f5b7be1a' },
  { id: 'sand-tee', name: 'Sand Print Tee', brand: 'Street Lab', cat: 'Tees', type: 't-shirt', price: 899, color: '#d9d0c1', img: '1576566588028-4147f3842f27' },
  { id: 'crest-tee', name: 'Crest Black Tee', brand: 'Drape Basics', cat: 'Tees', type: 't-shirt', price: 749, color: '#1b1b1b', img: '1618354691373-d851c5c3a990' },
  { id: 'cloud-sweat', name: 'Cloud Sweatshirt', brand: 'Drape Basics', cat: 'Outerwear', type: 'sweatshirt', price: 1299, color: '#f7f7f7', img: '1620799140408-edc6dcb6d633' },
  { id: 'grey-hoodie', name: 'Heather Grey Hoodie', brand: 'Northwood', cat: 'Outerwear', type: 'hoodie', price: 1999, color: '#9ca3af', img: '1556821840-3a63f95609a7' },
  { id: 'rust-bomber', name: 'Rust Bomber Jacket', brand: 'Northwood', cat: 'Outerwear', type: 'bomber jacket', price: 2999, color: '#b8643f', tag: 'Bestseller', img: '1591047139829-d91aecb6caea' },
  { id: 'biker-leather', name: 'Biker Leather Jacket', brand: 'Moto Co.', cat: 'Outerwear', type: 'leather jacket', price: 5499, color: '#0f0f0f', img: '1551028719-00167b16eac5' },
  { id: 'windowpane-suit', name: 'Windowpane Suit Blazer', brand: 'Drape Formal', cat: 'Formal', type: 'suit blazer with waistcoat, shirt and tie', price: 6999, color: '#3d5a8a', img: '1594938298603-c8148c4dae35' },
  { id: 'scarlet-gown', name: 'Scarlet Evening Gown', brand: 'Maison Rouge', cat: 'Women', type: 'full-length evening dress', price: 4499, color: '#c21d2b', full: true, img: '1595777457583-95e059d581b8' },
  { id: 'fringe-poncho', name: 'Crochet Fringe Poncho', brand: 'Maison Rouge', cat: 'Women', type: 'crochet poncho top', price: 1599, color: '#efe6cf', img: '1434389677669-e08b4cac3105' },
]

// card thumbnails are cropped 4:5; images sent to the AI keep the whole frame
export const garmentImg = (g, w = 400, full = false) =>
  full ? `${U(g.img)}?auto=format&fit=max&w=${w}&q=85` : `${U(g.img)}?auto=format&fit=crop&w=${w}&h=${Math.round(w * 1.25)}&q=80`

export const money = n => `₹${Math.round(n).toLocaleString('en-IN')}`

// Same prompt the server uses. Shown in the Google Flow handoff screen for manual use.
export const buildPrompt = g => {
  const name = g?.name || 'the garment'
  const type = g?.type || 'garment'
  const area = g?.full ? 'Replace the full outfit with the dress.' : 'Replace only the upper-body clothing; keep trousers/lower clothing unchanged.'
  return [
    'Virtual try-on.',
    'Image 1 is a photo of a customer. Image 2 shows a catalogue garment: ' + `"${name}" (${type}).`,
    'Create a photorealistic photo of the SAME person from image 1 wearing the garment from image 2.',
    "Keep the person's face, identity, skin tone, hair, body shape, pose, expression, background, lighting and camera framing exactly as in image 1.",
    area,
    "Reproduce the garment's colour, fabric texture, pattern, print, collar, buttons and cut faithfully, with natural fit, folds and shadows.",
    'Ignore any other person, mannequin, hanger or background in image 2.',
    'Output one image only.',
  ].join(' ')
}
