# Timbres APS — primeira etapa
O AmpS anterior aplica principalmente a resposta do gabinete a partir de um impulso; isso não é a resposta dinâmica de um amplificador. A nova opção **Timbre APS desta pista** usa filtros antes e depois da saturação, curva assimétrica com sobreamostragem 4× e compensação fixa de ganho. Há duas opções de baixo, duas de guitarra, uma de teclas e uma de bateria. Não são cópias de marcas, capturas de hardware, IA neural nem substituição automática da execução. Use de preferência sinal DI em baixo e guitarra para não dobrar a coloração de uma gravação que já veio amplificada.
 
O timbre é opcional, persiste no projeto, não modifica a mídia e passa pela mesma cadeia que alimenta reprodução e render da mix. Quando ativo substitui o drive/cor simples e mantém EQ, dinâmica e gabinete escolhido. Separadamente o compressor de canal ganhou cinco pontos de partida: segurar picos, firmar baixo, dar ataque à bateria, estabilizar voz e suavizar a dinâmica; todos editáveis, sem ganho de compensação automático.

## Referências e próximos testes
- [JUCE — saturação e convolução](https://juce.com/tutorials/tutorial_dsp_convolution/): separar resposta não linear do estágio de amp e resposta linear de caixa/microfone.
- [Neural Amp Modeler](https://github.com/sdatkinson/neural-amp-modeler): referência para capturas de equipamento. Antes de integrar, revisar licença do motor e de cada perfil separadamente, usar perfis próprios/autorizados e medir latência/CPU e aliasing.
- [Guitarix](https://guitarix.org/): referência de modularidade entre amp, efeitos e caixa. Não foi copiado código, nem redistribuído pacote ou modelo de terceiros.

Validação de produto: renderizar a mesma execução DI em cada cadeia, dar volumes semelhantes às amostras, comparar às cegas com captações reais e medir picos, latência e CPU. Ensaiar baixo, guitarra, bateria e teclas em uma banda inteira e em Android de entrada. Depois testar compressor com controle de detecção e paralelo; no modo iniciante, oferecer escolhas em linguagem de músico e não aplicar reamp agressivo sem consentimento. O critério é melhorar o que se ouve no contexto da música, não aumentar o volume.
