import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recipesApi, sessionsApi } from '../api/client.js';
import RecipeConstructor from './RecipeConstructor.jsx';
import RecipeConstructorV2 from './RecipeConstructor_V2.jsx';

vi.mock('../api/client.js', () => ({
    recipesApi: { create: vi.fn() },
    sessionsApi: { create: vi.fn() },
}));

const saaz = 'Saaz / Жатецкий';
const malt = 'Pilsner (Пилснер)';
const yeast = 'SafAle US-05';

const constructors = [
    { name: 'основная форма', Page: RecipeConstructor, addIngredient: 'Добавить ингредиент', addHop: 'Внести хмель' },
    { name: 'форма V2', Page: RecipeConstructorV2, addIngredient: '+ ДОБАВИТЬ', addHop: '+ ХМЕЛЬ' },
];

function change(field, value) {
    fireEvent.change(field, { target: { value } });
}

function panel(heading) {
    return within(screen.getByRole('heading', { name: heading }).closest('section, .recipe-v2-panel'));
}

function ingredientFields(index) {
    const ingredients = panel('Ингредиенты');
    const type = ingredients.getAllByRole('combobox').filter(select => select.options[0]?.value === 'Солод')[index];
    return {
        type,
        name: within(type.parentElement).getAllByRole('combobox')[1],
        amount: ingredients.getAllByPlaceholderText('Кол-во')[index],
        unit: ingredients.getAllByPlaceholderText('Кол-во')[index].nextElementSibling,
    };
}

describe.each(constructors)('$name', ({ Page, addIngredient, addHop }) => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('alert', vi.fn());
        recipesApi.create.mockResolvedValue({ id: 21 });
        sessionsApi.create.mockResolvedValue({ id: 42 });
        localStorage.setItem('ob_custom_ingredients', JSON.stringify({
            hop: [{ id: 'custom-hop', name: 'Свой хмель', alpha: '9%' }],
            malt: [{ id: 'custom-malt', name: 'Свой солод', color: '10 EBC' }],
            yeast: [{ id: 'custom-yeast', name: 'Свои дрожжи' }],
        }));
        render(<MemoryRouter><Page /></MemoryRouter>);
        change(screen.getByPlaceholderText('Напр: Жигулевское'), 'Тестовый рецепт');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.removeItem('ob_custom_ingredients');
    });

    function addRecipeHop(name, amount, unit = 'г') {
        const index = panel('Ингредиенты').queryAllByPlaceholderText('Кол-во').length;
        fireEvent.click(screen.getByRole('button', { name: addIngredient }));
        const fields = ingredientFields(index);
        change(fields.type, 'Хмель');
        change(fields.name, name);
        change(fields.amount, amount);
        change(fields.unit, unit);
    }

    function addScheduledHop(name, amount) {
        fireEvent.click(screen.getByRole('button', { name: addHop }));
        const schedule = panel(/Внесение хмеля на варке|График хмеля/);
        const variety = schedule.getAllByRole('combobox').at(-1);
        const amountField = schedule.getAllByRole('spinbutton').at(-2);
        change(variety, name);
        change(amountField, amount);
        return { variety, amountField };
    }

    it('показывает ингредиенты по типу и сбрасывает сорт при смене типа', () => {
        fireEvent.click(screen.getByRole('button', { name: addIngredient }));
        const { type, name } = ingredientFields(0);
        const options = within(name);

        expect(options.getByRole('option', { name: malt })).toBeInTheDocument();
        expect(options.getByRole('option', { name: 'Свой солод' })).toBeInTheDocument();
        expect(options.queryByRole('option', { name: 'Citra' })).not.toBeInTheDocument();
        change(name, malt);

        change(type, 'Хмель');
        expect(name).toHaveValue('');
        expect(options.getByRole('option', { name: 'Citra' })).toBeInTheDocument();
        expect(options.getByRole('option', { name: 'Свой хмель' })).toBeInTheDocument();
        expect(options.queryByRole('option', { name: malt })).not.toBeInTheDocument();
        expect(options.queryByRole('option', { name: 'Свой солод' })).not.toBeInTheDocument();
        change(name, 'Citra');

        change(type, 'Дрожжи');
        expect(name).toHaveValue('');
        expect(options.getByRole('option', { name: yeast })).toBeInTheDocument();
        expect(options.getByRole('option', { name: 'Свои дрожжи' })).toBeInTheDocument();
        expect(options.queryByRole('option', { name: malt })).not.toBeInTheDocument();
        expect(options.queryByRole('option', { name: 'Citra' })).not.toBeInTheDocument();
    });

    it('суммирует граммы по сортам и блокирует сохранение и запуск при расхождении', async () => {
        const save = screen.getByRole('button', { name: /^сохранить$/i });
        const start = screen.getByRole('button', { name: /^начать варку$/i });
        expect(screen.getByRole('button', { name: addHop })).toBeDisabled();
        addRecipeHop('Citra', '0.02', 'кг');
        addRecipeHop('Citra', '30');
        addRecipeHop(saaz, '50');

        const { variety } = addScheduledHop('Citra', '50');
        expect(Array.from(variety.options, option => option.value)).toEqual(['', 'Citra', saaz]);
        const { amountField } = addScheduledHop(saaz, '40');
        expect(screen.getByText(`${saaz}. Осталось распределить 10 г.`)).toBeInTheDocument();
        fireEvent.click(save);
        fireEvent.click(start);
        expect(recipesApi.create).not.toHaveBeenCalled();
        expect(sessionsApi.create).not.toHaveBeenCalled();

        change(amountField, '60');
        expect(screen.getByText(`${saaz}. Превышение на 10 г. В рецепте 50 г.`)).toBeInTheDocument();
        fireEvent.click(save);
        fireEvent.click(start);
        expect(recipesApi.create).not.toHaveBeenCalled();
        expect(sessionsApi.create).not.toHaveBeenCalled();

        change(amountField, '40');
        const secondSaaz = addScheduledHop(saaz, '20');
        expect(screen.getByText(`${saaz}. Превышение на 10 г. В рецепте 50 г.`)).toBeInTheDocument();
        fireEvent.click(start);
        expect(recipesApi.create).not.toHaveBeenCalled();

        change(secondSaaz.amountField, '10');
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        fireEvent.click(start);
        await waitFor(() => expect(sessionsApi.create).toHaveBeenCalledWith({
            recipe_id: 21, type: 'brewing', status: 'active',
        }));
        expect(recipesApi.create).toHaveBeenCalledWith(expect.objectContaining({
            hop_additions: [
                expect.objectContaining({ name: 'Citra', amount: 50 }),
                expect.objectContaining({ name: saaz, amount: 40 }),
                expect.objectContaining({ name: saaz, amount: 10 }),
            ],
        }));
    });

    it('обновляет график после смены типа ингредиента и сохраняет рецепт после исправления', async () => {
        addRecipeHop('Свой хмель', '50');
        addRecipeHop('Citra', '50');
        const { variety } = addScheduledHop('Свой хмель', '50');
        const { type } = ingredientFields(0);
        change(type, 'Дрожжи');

        expect(variety).toHaveValue('');
        expect(Array.from(variety.options, option => option.value)).toEqual(['', 'Citra']);
        expect(screen.getByText('Внесение №1. Выберите сорт хмеля из ингредиентов рецепта.')).toBeInTheDocument();

        const save = screen.getByRole('button', { name: /^сохранить$/i });
        fireEvent.click(save);
        expect(recipesApi.create).not.toHaveBeenCalled();
        change(variety, 'Citra');
        fireEvent.click(save);
        await waitFor(() => expect(recipesApi.create).toHaveBeenCalledOnce());
        expect(sessionsApi.create).not.toHaveBeenCalled();
    });

    it('сохраняет рецепт без хмеля', async () => {
        fireEvent.click(screen.getByRole('button', { name: /^сохранить$/i }));
        await waitFor(() => expect(recipesApi.create).toHaveBeenCalledWith(
            expect.objectContaining({ hop_additions: [] }),
        ));
    });
});
