import { DEFAULT_HOPS, DEFAULT_MALTS, DEFAULT_YEASTS, getIngredientsFromStorage } from './ingredients.js';

export const INGREDIENT_DICTIONARY_KEYS = { Солод: 'malt', Хмель: 'hop', Дрожжи: 'yeast' };
export const RECIPE_INGREDIENT_TYPES = [...Object.keys(INGREDIENT_DICTIONARY_KEYS), 'Вода', 'Добавка'];

export function getRecipeIngredientDictionary() {
    const custom = getIngredientsFromStorage();
    return {
        malt: [...DEFAULT_MALTS, ...(custom?.malt ?? [])],
        hop: [...DEFAULT_HOPS, ...(custom?.hop ?? [])],
        yeast: [...DEFAULT_YEASTS, ...(custom?.yeast ?? [])],
    };
}

export function changeRecipeIngredient(ingredient, field, value) {
    if (field !== 'type' || value === ingredient.type) {
        return { ...ingredient, [field]: value };
    }

    let unit = ingredient.unit;
    if (value === 'Хмель') unit = 'г';
    else if (value === 'Вода') unit = 'л';
    else if (ingredient.type === 'Хмель' || unit === 'л') unit = 'кг';

    return { ...ingredient, type: value, name: '', unit };
}

const GRAMS_PER_UNIT = new Map([
    ['г', 1], ['гр', 1], ['g', 1],
    ['кг', 1000], ['kg', 1000],
]);
const gramsFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 9 });

export function getHopSchedule(ingredients, additions) {
    const planned = new Map();
    const scheduled = new Map();
    const errors = [];

    ingredients.forEach((ingredient, index) => {
        if (ingredient.type !== 'Хмель') return;
        const name = ingredient.name.trim();
        if (!name) {
            errors.push(`Ингредиент №${index + 1}. Выберите сорт хмеля.`);
            return;
        }

        const unit = ingredient.unit.trim().toLowerCase().replace(/\.$/, '');
        const grams = Number(ingredient.amount) * GRAMS_PER_UNIT.get(unit);
        const total = planned.get(name) ?? 0;
        if (!Number.isFinite(grams) || grams <= 0) {
            errors.push(`${name}. Укажите массу хмеля больше нуля в граммах или килограммах.`);
            planned.set(name, total);
            return;
        }
        planned.set(name, total + grams);
    });

    additions.forEach((addition, index) => {
        const name = addition.name;
        const grams = Number(addition.amount);
        if (!planned.has(name)) {
            errors.push(`Внесение №${index + 1}. Выберите сорт хмеля из ингредиентов рецепта.`);
        } else if (!Number.isFinite(grams) || grams <= 0) {
            errors.push(`Внесение №${index + 1}. Укажите массу хмеля больше нуля.`);
        } else {
            scheduled.set(name, (scheduled.get(name) ?? 0) + grams);
        }
    });

    for (const [name, grams] of planned) {
        const difference = grams - (scheduled.get(name) ?? 0);
        // Ignore rounding noise when summing fractional grams.
        if (difference > 1e-9) {
            errors.push(`${name}. Осталось распределить ${gramsFormat.format(difference)} г.`);
        } else if (difference < -1e-9) {
            errors.push(`${name}. Превышение на ${gramsFormat.format(-difference)} г. В рецепте ${gramsFormat.format(grams)} г.`);
        }
    }

    return { planned, errors };
}
