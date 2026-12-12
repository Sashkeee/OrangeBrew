import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Register from './Register';
import { useAuth } from '../contexts/AuthContext';

vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it('blocks an invalid username and submits the form after it is corrected', async () => {
    const login = vi.fn();
    const user = { username: 'Brewer42' };
    const fetchRegistration = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: 'test-token', user }),
    });
    useAuth.mockReturnValue({ login });
    vi.stubGlobal('fetch', fetchRegistration);
    render(<MemoryRouter><Register /></MemoryRouter>);

    const username = screen.getByLabelText('Логин');
    const submit = screen.getByRole('button', { name: 'СОЗДАТЬ АККАУНТ' });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'brewer@example.com' } });
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'securePass123' } });
    fireEvent.change(screen.getByLabelText('Подтвердите пароль'), { target: { value: 'securePass123' } });
    fireEvent.click(screen.getByRole('checkbox'));

    for (const value of ['   ', 'Пивовар42', 'Br\u0435wer']) {
        fireEvent.change(username, { target: { value } });
        fireEvent.click(submit);
        expect(screen.getByRole('alert')).toHaveTextContent('начинаться с латинской буквы');
    }
    expect(fetchRegistration).not.toHaveBeenCalled();

    fireEvent.change(username, { target: { value: user.username } });
    fireEvent.click(submit);
    await waitFor(() => expect(login).toHaveBeenCalledWith('test-token', user));
    const [[, request]] = fetchRegistration.mock.calls;
    expect(JSON.parse(request.body)).toMatchObject({ username: user.username });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
