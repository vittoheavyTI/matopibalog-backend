import { useState, type InputHTMLAttributes } from 'react';
import BotaoOlhinho from './BotaoOlhinho';
export default function InputSenha(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [visivel, setVisivel] = useState(false);
  return (
    <span className="relative block">
      <input {...props} type={visivel ? 'text' : 'password'} className={`${props.className || ''} pr-12`} />
      <BotaoOlhinho visivel={visivel} aoAlternar={() => setVisivel((v) => !v)} />
    </span>
  );
}
