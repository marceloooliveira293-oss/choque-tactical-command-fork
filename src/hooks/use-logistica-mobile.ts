import { useEffect, useState } from 'react';
import { useVoltarFecha } from '@/hooks/use-voltar-fecha';

const CELULAR = '(max-width: 767px)';

/** Copia o título de cada coluna para as células, para o CSS mostrar cada linha como um cartão. */
const rotularTabelas = () => {
  document.querySelectorAll<HTMLTableElement>('table:not([role=grid])').forEach((tabela) => {
    const titulos = Array.from(tabela.querySelectorAll(':scope > thead > tr:last-child > th')).map((th) => th.textContent?.trim() ?? '');
    if (!titulos.length) return;
    tabela.dataset.cartao = '';
    tabela.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr, :scope > tfoot > tr').forEach((linha) => {
      let coluna = 0;
      Array.from(linha.cells).forEach((celula) => {
        const rotulo = celula.colSpan === 1 ? titulos[coluna] : '';
        coluna += celula.colSpan;
        if ((celula.dataset.rotulo ?? '') === (rotulo ?? '')) return;
        if (rotulo) celula.dataset.rotulo = rotulo;
        else delete celula.dataset.rotulo;
      });
    });
  });
};

const JANELA_ABERTA = 'body > [role=dialog][data-state=open], body > [role=alertdialog][data-state=open]';
const fecharJanela = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

/**
 * Liga os ajustes de celular da Gestão e Logística (estilos em src/index.css, ".logistica-mobile"):
 * tabelas em cartões, janelas na largura da tela e botão "voltar" do aparelho fechando a janela aberta.
 * No computador não faz nada.
 */
export function useLogisticaMobile() {
  const [janelas, setJanelas] = useState(0);
  useVoltarFecha(janelas >= 1, fecharJanela);
  useVoltarFecha(janelas >= 2, fecharJanela);

  useEffect(() => {
    const midia = window.matchMedia(CELULAR);
    let quadro = 0;
    const atualizar = () => {
      quadro = 0;
      rotularTabelas();
      setJanelas(document.querySelectorAll(JANELA_ABERTA).length);
    };
    const observador = new MutationObserver(() => { if (!quadro) quadro = requestAnimationFrame(atualizar); });

    const parar = () => {
      observador.disconnect();
      if (quadro) cancelAnimationFrame(quadro);
      quadro = 0;
      document.body.classList.remove('logistica-mobile');
      setJanelas(0);
    };
    const aplicar = () => {
      if (!midia.matches) { parar(); return; }
      document.body.classList.add('logistica-mobile');
      observador.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
      atualizar();
    };

    aplicar();
    midia.addEventListener('change', aplicar);
    return () => { midia.removeEventListener('change', aplicar); parar(); };
  }, []);
}
