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
