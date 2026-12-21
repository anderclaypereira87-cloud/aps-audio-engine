# APS Audio Engine | Estudo técnico de mixagem e masterização

**Decisão:** transformar a APS numa mesa assistida que escuta antes de mudar o áudio, mostra por que decidiu e preserva a execução. Começar pela análise por trechos, não por mais um gerador ou um preset “milagroso”.

## 1. O que as referências mundiais ensinam

| Referência primária | Prática útil | Decisão na APS |
|---|---|---|
| [iZotope Neutron — Mix Assistant e Unmask](https://www.izotope.com/en/products/neutron/features/mix-assistant) | O conflito de frequências se resolve entre instrumentos que disputam espaço. | Analisar a pista e o grupo. Ignorar conflito aparente se as pistas não tocam juntas. Depois, indicar em quais trechos o conflito aparece e propor cortes moderados. |
| [sonible smart:EQ 4](https://www.sonible.com/products/smarteq4/) | A prioridade de um instrumento depende do papel dele na mix, não só do espectro. | Manter o papel revisável por pista e acrescentar hierarquia “na frente / sustentação / fundo”. Baixo não deve ficar automaticamente atrás só porque há voz. |
| [Avid TimeAdjuster](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Audio%20Plug-Ins%20Guide/TimeAdjuster.htm) e [Pro Tools — submixes](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part9_Mixing/Signal_Routing_for_Monitoring_and_Submix.htm) | Tratar atraso e polaridade como coisas diferentes; organizar em grupos antes do estéreo. | Primeiro oferecer diagnóstico de fase e escuta em mono. Nunca inverter ou realinhar overheads/sala sem revisão. Depois: buses de bateria, baixo, harmonia e vozes. |
| [iZotope Ozone — Master Assistant](https://www.izotope.com/community/blog/how-to-use-master-assistant-in-ozone) e [FabFilter Pro-L 2 — Output options](https://www.fabfilter.com/help/pro-l/using/outputoptions) | Referência não é só volume. Separar tom, largura, dinâmica, volume e teto; comparar com ganho compensado. | Uma referência com controle de intensidade; A/B no mesmo ponto e volume, sem alterar o arquivo exportado. Preservar versão dinâmica quando atingir o alvo exigiria esmagar transientes. |
| [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I) e [EBU — loudness e test set](https://tech.ebu.ch/loudness) | Volume percebido e picos entre amostras exigem medição validada. | O medidor atual deve ser rotulado como estimado até comparar com arquivos de conformidade e um medidor independente. −23 LUFS do R128 é referência de radiodifusão, não um alvo obrigatório para música. |

## 2. O que manter, mudar e deixar de fora

- **Manter:** originais intactos, limpeza reversível, compressor manual com prioridade quando ligado, previsão de mix/master, exportação em WAV, troca de timbre só quando pedida.
- **Trocar:** diagnóstico pelos 30 segundos mais fortes por janelas distribuídas no tempo; conflito espectral global por evidência de que as pistas têm atividade simultânea. Em seguida, tratar mudanças de seção e interações entre pares de instrumentos.
- **Não acrescentar agora:** troca de instrumento inteira e automática, correção de fase sem confirmação, “restauração” garantida de áudio estourado, geração de stems apresentada como captação real. Separação geral de voz/baixo/bateria/outros e isolamento de cada microfone não são a mesma tarefa.
- **Evitar no fluxo:** um preset igual para toda gravação, EQ duplicado e compressor automático empilhado ao manual. Preset é ponto de partida; referência e edição manual mandam.

## 3. Primeiro incremento implementado nesta revisão

A APS mede o pico de amostra ao longo da pista e distribui até seis janelas de análise nos trechos com sinal, com até 30 segundos somados de análise detalhada. Um arquivo curto pode ser analisado inteiro. São respeitados os cortes da região; os tempos das janelas aparecem nos detalhes de cada pista.

A análise espectral usa a energia dos canais separadamente, evitando tratar uma gravação estéreo em oposição de fase como silêncio somente porque a soma mono cancela. Os pares são filtrados por atividade simultânea usando o início de cada pista. Testes com sinais artificiais cobrem intro silenciosa, passagem suave, seção forte, final diferente e pistas deslocadas.

**Limite desta etapa:** a curva de EQ e o compressor continuam sendo sugestões globais por pista. Atividade simultânea não prova mascaramento em um intervalo específico. Marcar o conflito na linha do tempo e automatizar por seção são próximos passos, com controles reversíveis. O LUFS da pista exibido no assistente é estimado a partir das janelas; não é uma medição certificada da master exportada.

## 4. Próximas entregas e como provar qualidade

1. **Fase e imagem estéreo:** diagnosticar atraso e polaridade separadamente com sinais de teste conhecidos; verificar em mono/estéreo; decisão manual e bypass. Sala e overheads mantêm o tempo original por padrão.
2. **Mix por seção e grupos:** localizar conflitos com carga espectral simultânea por banda e trecho. Aplicar sugestões com transições suaves; limitar redução por banda e comparar com uma mix feita à mão. Não reduzir tudo só para “caber” no gráfico.
3. **Timbre A/B/C por pista:** original, tratada, alternativa. Alinhar tempos, compensar volume e só oferecer mescla quando os sinais puderem ser somados sem cancelamento ruim. Kits autorizados e os ataques originais são pré-requisitos.
4. **Validação de master:** sinal sintético, arquivos EBU permitidos e pelo menos sessões autorizadas de fusion, forró e rock. Verificar picos, loudness, dinâmica, estéreo, reversão e compatibilidade no celular. Usar escuta cega no mesmo volume; comparar com referências comerciais de forma autorizada, sem copiar material ou treinar modelos sem licença.

A prova de qualidade vai ser ouvir uma sessão de banda real e conferir se a mix melhora sem apagar a interpretação. Código em revisão; o estúdio público não foi alterado.

## 5. Critério de produto: modo simples antes dos controles de estúdio

A pessoa não precisa escolher frequências, razão ou LUFS para começar. O modo guiado oferece três ações: importar as pistas, escolher **Natural**, **Mais claro** ou **Mais impacto**, e preparar o som. As escolhas mudam o comportamento do assistente e a meta de saída; não são nomes diferentes para o mesmo efeito. Os ajustes manuais ficam em **Opções avançadas**.

A audição alterna entre a sessão antes do processamento, a mix e a master, no mesmo ponto e com volume de monitoração igualado. A exportação preserva o volume final calculado, não o ganho da comparação. A APS não promete tirar detalhe que não foi gravado e não troca instrumentos por conta própria. O fluxo deve ser testado com pessoas sem experiência: elas precisam conseguir importar, distinguir antes/depois e baixar sem saber o que é um compressor.

## 6. Acesso e custo

Prioridade de produto: gravação, edição de pistas, mix guiada, escuta A/B e exportação local sem depender de chamada a uma API paga para cada faixa. Recursos que exigem processamento remoto devem ser claramente opcionais, com o custo mostrado antes do envio. A revisão não muda preços nem permissões do site atual. Usabilidade e funcionamento em computadores modestos são critérios de lançamento, não detalhes posteriores.
