import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ImportarMotoristasModal } from './ImportarMotoristasModal';
vi.mock('../api',()=>({default:{post:vi.fn()}}));
describe('ImportarMotoristasModal',()=>{
 it('explica formatos e confirmação antes de criar',()=>{
  render(<ImportarMotoristasModal aberto aoFechar={vi.fn()} aoConcluir={vi.fn()}/>);
  expect(screen.getByText(/Excel \(\.xlsx\), CSV, XML, Word \(\.docx\) ou PDF/)).toBeInTheDocument();
  expect(screen.getByText(/Nada é criado antes/)).toBeInTheDocument();
 });
});
