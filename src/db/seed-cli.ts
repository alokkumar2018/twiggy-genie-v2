import { getDb, seedDatabase, closeDb } from './index.js';

const force = process.argv.includes('--force');
const db = getDb();
const result = seedDatabase(db, { force, seedDemoUser: true });
console.log('Database seeded:', result);
closeDb();
