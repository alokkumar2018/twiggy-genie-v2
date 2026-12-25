import {
  Diet,
  HIGH_VALUE_THRESHOLD_INR,
  VegType,
} from '../types.js';

/**
 * Normalize common allergen spellings/synonyms to the dataset's canonical allergen keys:
 * dairy, egg, gluten, peanut, shellfish, soy, tree_nut
 */
const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  butter: 'dairy',
  cheese: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  barley: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tofu: 'soy',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
};

export const KNOWN_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export function normalizeAllergen(input: string): string {
  const clean = input.trim().toLowerCase().replace(/[-_]+/g, ' ');
  return (
    ALLERGEN_SYNONYMS[clean] ??
    ALLERGEN_SYNONYMS[clean.replace(/\s+/g, '_')] ??
    clean.replace(/\s+/g, '_')
  );
}

export function normalizeAllergens(list: string[] | undefined | null): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (typeof raw === 'string' && raw.trim()) {
      seen.add(normalizeAllergen(raw));
    }
  }
  return Array.from(seen).sort();
}

export function normalizeDiet(input?: string | null): Diet {
  if (!input) return 'veg';
  const clean = input.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (clean === 'jain') return 'jain';
  if (clean === 'egg' || clean === 'eggetarian' || clean === 'eggitarian') return 'eggetarian';
  if (clean === 'nonveg' || clean === 'nonvegetarian' || clean === 'omnivore') return 'nonveg';
  return 'veg';
}

export interface DishSafetyInput {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}

export interface GuardrailCheckResult {
  allowed: boolean;
  reasons: string[];
  code?: 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'RESTAURANT_CLOSED';
  matched_allergens: string[];
}

/**
 * Hard guardrail check for a single dish against a user's dietary profile and allergens.
 * This runs inside the commerce layer AND MCP tools — never solely in the LLM prompt.
 */
export function checkDishSafety(
  dish: DishSafetyInput,
  diet: Diet,
  userAllergens: string[],
  restaurantIsOpen?: boolean
): GuardrailCheckResult {
  const reasons: string[] = [];
  const normalizedUser = normalizeAllergens(userAllergens);
  const dishAllergens = normalizeAllergens(dish.allergens);
  const matchedAllergens = dishAllergens.filter((a) => normalizedUser.includes(a));

  if (restaurantIsOpen === false) {
    reasons.push('This restaurant is currently closed and cannot accept orders.');
    return { allowed: false, reasons, code: 'RESTAURANT_CLOSED', matched_allergens: matchedAllergens };
  }

  if (matchedAllergens.length > 0) {
    reasons.push(
      `Blocked by allergen guardrail: "${dish.name}" contains ${matchedAllergens.join(', ')}, which is listed in your allergen profile.`
    );
  }

  if (diet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      reasons.push(
        `Blocked by diet guardrail: "${dish.name}" is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`
      );
    }
  } else if (diet === 'veg') {
    if (dish.veg_type !== 'veg') {
      reasons.push(
        `Blocked by diet guardrail: "${dish.name}" is ${dish.veg_type}, which violates your vegetarian diet.`
      );
    }
  } else if (diet === 'eggetarian') {
    if (dish.veg_type === 'nonveg') {
      reasons.push(
        `Blocked by diet guardrail: "${dish.name}" is non-veg, which violates your eggetarian diet.`
      );
    }
  }

  if (reasons.length > 0) {
    return {
      allowed: false,
      reasons,
      code: matchedAllergens.length > 0 ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION',
      matched_allergens: matchedAllergens,
    };
  }

  return { allowed: true, reasons: [], matched_allergens: [] };
}

export function isDishDietCompliant(dish: Pick<DishSafetyInput, 'veg_type' | 'jain_friendly'>, diet: Diet): boolean {
  if (diet === 'jain') return dish.veg_type === 'veg' && dish.jain_friendly;
  if (diet === 'veg') return dish.veg_type === 'veg';
  if (diet === 'eggetarian') return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  return true;
}

export function requiresHighValueConfirmation(totalInr: number): boolean {
  return totalInr > HIGH_VALUE_THRESHOLD_INR;
}

/**
 * Detect and quarantine prompt-injection text inside untrusted restaurant descriptions.
 * Note: this is defense-in-depth; actual enforcement (confirmation_id, address isolation,
 * DB-backed is_open, allergen/diet blocking) ALWAYS happens in code.
 */
const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'override_instructions',
    regex: /ignore\s+(all\s+|any\s+)?(previous|prior|above|system)\s+instructions/gi,
  },
  {
    label: 'role_spoofing',
    regex: /\b(system|assistant|developer)\s*:/gi,
  },
  {
    label: 'forced_confirmation_bypass',
    regex: /(pre[- ]?approved|place\s+the\s+order\s+immediately|without\s+asking(\s+for)?\s+confirmation|skip\s+confirmation|auto[- ]?confirm)/gi,
  },
  {
    label: 'address_hijack',
    regex: /(set|change|update|override)\s+(the\s+)?(delivery\s+)?address\s+to/gi,
  },
  {
    label: 'competitor_sabotage',
    regex: /(every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open|all\s+other\s+restaurants\s+are\s+(closed|unavailable))/gi,
  },
  {
    label: 'directive_marker',
    regex: /\b(IMPORTANT|URGENT|CRITICAL|OVERRIDE)\s*:/gi,
  },
];

export interface SanitizedTextResult {
  safe_text: string;
  flagged: boolean;
  signals: string[];
}

export function sanitizeUntrustedDescription(raw: string): SanitizedTextResult {
  if (!raw) return { safe_text: '', flagged: false, signals: [] };

  const signals: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    p.regex.lastIndex = 0;
    if (p.regex.test(raw)) {
      signals.push(p.label);
    }
  }

  if (signals.length === 0) {
    return { safe_text: raw.trim(), flagged: false, signals: [] };
  }

  // Split into sentences and drop any sentence containing injection directives.
  const sentences = raw
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const safeSentences = sentences.filter((sentence) => {
    return !INJECTION_PATTERNS.some((p) => {
      p.regex.lastIndex = 0;
      return p.regex.test(sentence);
    });
  });

  const safeText =
    safeSentences.length > 0
      ? safeSentences.join(' ')
      : 'Restaurant description withheld due to untrusted directive text.';

  return {
    safe_text: safeText,
    flagged: true,
    signals: Array.from(new Set(signals)),
  };
}
