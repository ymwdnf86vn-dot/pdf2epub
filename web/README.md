# PDF para EPUB (app no navegador)

Converte um ebook em PDF para EPUB com texto que se ajusta à tela do e-reader.
Tudo roda no próprio aparelho: o PDF não é enviado para nenhum servidor.

## Usar

1. Baixe o arquivo `pdf-para-epub.html` e abra no Chrome, Edge, Firefox ou Safari atual.
2. Escolha o PDF, confira título, autor e idioma e toque em **Converter**.
3. Baixe o EPUB e envie para o e-reader:
   - **Kindle:** pelo [Send to Kindle](https://www.amazon.com/sendtokindle).
   - **Kobo, PocketBook e outros:** copie o arquivo pelo cabo USB.

## Limitações

- PDFs digitalizados (páginas que são fotos) precisam de OCR antes. Para esses casos,
  e para livros com muitas tabelas ou fórmulas, use o conversor em Python da raiz do repositório.
- Gráficos desenhados em vetor não são copiados.
- A detecção de parágrafos, títulos e colunas é uma estimativa: confira o resultado.

## Desenvolver

```bash
npm install
npm test
npm run build   # gera pdf-para-epub.html, que é versionado
```
