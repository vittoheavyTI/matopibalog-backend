import React from 'react';
import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';

// 404 amigável (Frente A): antes, qualquer URL desconhecida caía em silêncio no
// Dashboard e o usuário não sabia se tinha errado o endereço ou perdido acesso.
export const PaginaNaoEncontrada: React.FC = () => (
  <div className="p-8 max-w-lg mx-auto text-center">
    <Compass size={40} className="mx-auto text-gray-400" aria-hidden="true" />
    <h1 className="mt-4 text-2xl font-bold text-gray-800">Página não encontrada</h1>
    <p className="mt-2 text-sm text-gray-500">
      O endereço acessado não existe ou foi movido. Confira o link e tente novamente.
    </p>
    <Link
      to="/"
      className="mt-6 inline-flex min-h-11 items-center rounded-xl bg-green-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-green-800"
    >
      Voltar ao início
    </Link>
  </div>
);
