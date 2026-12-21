# APS: render integral em blocos — protótipo local
O modo de recortes da DAW continua separado. O novo renderizador experimental não substitui a reprodução normal do site e ainda não está integrado à interface. Ele processa pistas alinhadas com a mesma origem, lê PCM estéreo de decodificadores contínuos, mantém as memórias dos filtros e do compressor ao atravessar cada bloco e grava a mix em disco. Não faz compressão ou normalização independente por trecho.

## Uso
Requer Node.js e FFmpeg local. Use um JSON com a taxa, o total de quadros e uma lista de pistas:

```json
{
  "sampleRate": 44100,
  "frames": 1587600,
  "tracks": [
    {"file": "Baixo.wav", "gainDb": -1, "filters": [{"type": "highpass", "hz": 28}],
     "comp": {"threshold": -18, "ratio": 2, "attackMs": 24, "releaseMs": 150}},
    {"file": "Bateria.wav", "filters": [{"type": "peak", "hz": 270, "db": -0.8}]}
  ]
}
```

`node tools/aps-mix-blocks.mjs sessao.json mix.f32 8192`

O destino tem de ser novo; se o processo falhar o destino parcial é removido. A saída é PCM float32 estéreo little-endian, sem cabeçalho. Pistas que duram menos que a sessão são completadas por silêncio e declaradas em `shortInputs`. Pistas devem começar juntas e não ter diferentes latências de exportação. Este protótipo não modifica as fontes nem copia ou cria novas fontes por IA.

Para validação, renderize o mesmo manifesto duas vezes com 8192 e 25187 quadros. O PCM deve ser idêntico byte a byte, incluindo as regiões de emenda. A medição de memória reportada é do processo Node, não de todos os decodificadores filhos. O motor aceita blocos de áudio estéreo; não está validado para reprodução ou gravação de longo curso em Android.

## Master
Meça loudness integrado e true peak na mix inteira. Aplique um único ganho para o arquivo todo, pelo menor valor entre a diferença para o loudness desejado e a margem até o teto de pico, com folga de medição. Se o teto impedir o loudness de destino, aceite uma master menos alta; não normalize trechos isoladamente. Exporte e confirme duração, estéreo, 24 bits e pico em uma medição separada.

Próxima integração: worker e armazenamento em blocos por pista, leitura com backpressure, presets da interface associados à configuração do DSP e teste de equivalência entre o render do navegador e este protótipo. Para M4A, a interface ainda precisa de um caminho de decodificação incremental; a opção de recortes atual pode decodificar um arquivo comprimido inteiro por vez.

## Primeira integração web: WAV somente
No painel de mixagem, “Mix integral em blocos · WAV (teste)” aceita de 2 a 16 pistas WAV PCM de 16/24 bits, mono ou estéreo, todas na mesma taxa de 44,1 ou 48 kHz e com o mesmo início. Suporta até 10 minutos. O worker lê cada arquivo por fatias e faz duas passagens pelas fontes (medição de pico e gravação) e usa armazenamento temporário do próprio navegador para guardar apenas o WAV final de 24 bits. Se o espaço em disco do navegador falhar, o worker usa memória temporária apenas para o WAV final, limitado a 96 MiB. Não carrega todas as pistas em AudioBuffers e não envia o material a um servidor. A interface oferece cancelamento e remoção da saída temporária.

A primeira versão web apenas soma os canais com o equilíbrio exportado e, se necessário, aplica uma atenuação única pelo pico de amostra, usando teto de −2 dBFS. Não aplica a mixagem guiada, os inserts da DAW nem normalização por LUFS. Render local anterior e fluxo web usam o mesmo núcleo de blocos, mas configurações diferentes. Acessibilidade, limites de espaço em OPFS e desempenho real em Android e Safari ainda exigem teste em aparelho. M4A direto e reprodução integral com edição ficam como próximos passos.

## AAC/M4A no modo integral
Arquivos M4A com AAC a 44,1 ou 48 kHz podem ser decodificados em blocos quando o navegador tem decodificador compatível. O demux/ponte para decodificação nativa está no pacote local em `vendor/mediabunny` (MPL-2.0); não há CDN nem envio das pistas. Use a mesma taxa em todos os arquivos. O leitor leva em conta o timestamp inicial e descarta amostras de preparação antes do início; lacunas incompatíveis pedem reexportar a pista em WAV.

Em Chrome de desktop, os dez M4A do teste de 257,6 s produziram WAV estéreo de 24 bits com a duração esperada. Comparação contra o caminho WAV, com o mesmo balanço, mostrou atraso de zero amostras nas janelas do início, meio e final. Isso não certifica todos os codecs, aparelhos ou exportações; verificações de Android/Safari continuam pendentes.

### Controles do render web
“Como exportado” mantém os volumes das fontes, além dos ajustes manuais que o usuário escolher. “Equilibrar banda · suave” aplica filtros e compressão contínuos a instrumentos identificados pelo sufixo do arquivo; entradas desconhecidas ficam sem preset, com volume manual e silenciar disponíveis. Não é o mesmo algoritmo que analisa os timbres da sessão curta. O painel permite ouvir o WAV antes de baixar. Nenhum modo é chamado de master: o teto é de pico de amostra e não de true peak, e não há alvo integrado de LUFS no navegador para esta função.

### Finalização opcional de volume
A master integral opcional calcula loudness K-weighted por janelas de 400 ms com avanço de 100 ms e gates absoluto/relativo em blocos contínuos; oferece alvos de −16 ou −14 LUFS. Usa um único ganho, limitado por margem de pico estimado, preservando a dinâmica e evitando diferenças de volume entre blocos. Não tenta atingir o alvo a qualquer custo, não usa limitador variável e a estimativa interpolada de pico não é medição certificada.
