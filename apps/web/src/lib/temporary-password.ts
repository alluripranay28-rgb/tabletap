import { randomInt } from 'node:crypto';

/** Three readable groups, with 75 bits from a CSPRNG. No ambiguous 0/O/1/l.
 * Keep the existing staff handover flow; no dependency or paid service. */
const alphabet = '23456789abcdefghijkmnpqrstuvwxyz';
export function temporaryPassword(): string {
  return Array.from({ length: 3 }, () =>
    Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
  ).join('-');
}

/**
 * Owner-panel resets use a memorable food word plus four random digits.
 * This is deliberately easier to read out than a new-hire password, but
 * has a smaller search space. Staff should change it after signing in.
 * Never choose the word from the staff member's name or restaurant data.
 */
const resetWords = [
  'tomato', 'ginger', 'garlic', 'onion', 'carrot', 'potato', 'spinach', 'radish',
  'pumpkin', 'cucumber', 'cabbage', 'beetroot', 'turnip', 'celery', 'lettuce', 'broccoli',
  'cauliflower', 'mushroom', 'asparagus', 'zucchini', 'brinjal', 'okra', 'peas', 'beans',
  'lentil', 'chickpea', 'corn', 'capsicum', 'pepper', 'chilli', 'mint', 'basil',
  'coriander', 'parsley', 'dill', 'thyme', 'rosemary', 'oregano', 'sage', 'fennel',
  'cumin', 'turmeric', 'paprika', 'cinnamon', 'cardamom', 'clove', 'saffron', 'nutmeg',
  'sesame', 'mustard', 'anise', 'tamarind', 'coconut', 'almond', 'cashew', 'peanut',
  'walnut', 'pistachio', 'pecan', 'hazelnut', 'raisin', 'date', 'fig', 'olive',
  'mango', 'banana', 'apple', 'orange', 'lemon', 'lime', 'grape', 'guava',
  'papaya', 'pineapple', 'melon', 'peach', 'plum', 'cherry', 'kiwi', 'lychee',
  'apricot', 'pear', 'berry', 'strawberry', 'blueberry', 'raspberry', 'blackberry', 'avocado',
  'watermelon', 'passionfruit', 'pomegranate', 'jackfruit', 'grapefruit', 'tangerine', 'nectarine', 'mulberry',
  'gooseberry', 'cranberry', 'dragonfruit', 'sapota', 'jamun', 'rice', 'wheat', 'oats',
  'barley', 'millet', 'quinoa', 'semolina', 'flour', 'bread', 'toast', 'bun',
  'bagel', 'naan', 'roti', 'paratha', 'puri', 'dosa', 'idli', 'uttapam',
  'poha', 'upma', 'appam', 'pongal', 'biryani', 'pulao', 'khichdi', 'dal',
  'sambar', 'rasam', 'curry', 'korma', 'tikka', 'kebab', 'kofta', 'paneer',
  'tofu', 'chutney', 'pickle', 'raita', 'yogurt', 'butter', 'cheese', 'cream',
  'milk', 'ghee', 'honey', 'sugar', 'jaggery', 'syrup', 'jam', 'jelly',
  'cocoa', 'coffee', 'tea', 'chai', 'mocha', 'latte', 'espresso', 'juice',
  'lassi', 'buttermilk', 'lemonade', 'smoothie', 'soup', 'salad', 'sandwich', 'burger',
  'pizza', 'pasta', 'noodles', 'ramen', 'taco', 'burrito', 'nacho', 'salsa',
  'hummus', 'falafel', 'pita', 'wrap', 'dumpling', 'momo', 'wonton', 'samosa',
  'pakora', 'bhaji', 'kachori', 'dhokla', 'chaat', 'golgappa', 'bhel', 'sev',
  'papad', 'cracker', 'biscuit', 'cookie', 'waffle', 'pancake', 'muffin', 'brownie',
  'cupcake', 'donut', 'pudding', 'custard', 'kheer', 'halwa', 'laddu', 'jalebi',
  'barfi', 'kulfi', 'shrikhand', 'rasgulla', 'peda', 'rabri', 'fudge', 'caramel',
  'toffee', 'chocolate', 'vanilla', 'sorbet', 'sundae', 'omelette', 'egg', 'chicken',
  'fish', 'prawn', 'crab', 'salmon', 'tuna', 'shrimp', 'lamb', 'mutton',
  'steak', 'sausage', 'cutlet', 'roast', 'grill', 'stew', 'broth', 'gravy',
  'sauce', 'relish', 'dip', 'ketchup', 'mayonnaise', 'vinegar', 'dressing', 'icing',
  'frosting', 'granola', 'cereal', 'popcorn', 'pretzel', 'croissant', 'pastry', 'cake',
  'pie', 'tart', 'scone', 'crumble', 'mousse', 'fritter',
] as const;

export function staffResetPassword(): string {
  return resetWords[randomInt(resetWords.length)] + '-' + randomInt(1000, 10000);
}

/**
 * Who may create or reset whom. A manager may hire a waiter, a cashier or
 * the kitchen; only an owner may make a manager; and nobody makes an owner
 * from inside the app, because the person who can do that can take the
 * business.
 */
export { STAFF_RANK as RANK } from './staff-password-reset.ts';
