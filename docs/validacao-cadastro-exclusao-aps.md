# Validação do cadastro e da exclusão (APS)

Uso interno, em homologação. Este roteiro não publica política, não habilita cobrança e não executa exclusão em produção.

## Entrada segura

1. No Supabase, confirme com o responsável o nome e o ref do projeto exclusivo do APS. Se aparecer apenas a organização Instituto DMap ou o ref não estiver confirmado, pare. Não rode este roteiro em nenhum projeto clínico.
2. Use a prévia controlada pelo APS e duas contas de teste, A e B, com e-mails distintos que a equipe controle. Não use conta de cliente ou do proprietário. Prepare arquivos sintéticos curtos; não envie gravações de usuários.
3. Revise o plano de SMTP antes de ativar cadastros externos. O SMTP padrão do Supabase não serve para cadastros públicos; use SMTP próprio configurado pelo mantenedor e teste confirmação e recuperação de senha. O alias de contato não substitui o SMTP.
4. Configure a URL de callback do Google com o ref do APS. Mantenha Client Secret e chaves administrativas fora do código, da prévia, de logs e de mensagens.

## Inventário inicial: consultas só de metadados

A tabela de perfis da migração referencia auth.users com ON DELETE CASCADE. Isso **não** prova que áudio, projetos, backups ou registros de pagamento foram excluídos. Após confirmar o projeto, rode as consultas abaixo em modo leitura e revise também os provedores externos e os serviços em uso. Não consulte dados de clientes para produzir o inventário.

```sql
select table_schema, table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and column_name in ('user_id','owner_id','account_id','profile_id')
order by 1, 2, 3;

select conrelid::regclass::text as tabela,
       pg_get_constraintdef(oid) as regra
from pg_constraint
where contype = 'f' and confrelid = 'auth.users'::regclass
order by 1;

select id, public
from storage.buckets
order by 1;
```

Complete o mapa manualmente: para cada dado, registre serviço, vínculo com o titular, se é sincronizado, ação de exclusão, prazo/razão de eventual retenção e como verificar a remoção. A primeira consulta não encontra colunas com nomes diferentes; revise tabelas faltantes, buckets, filas, cópias locais e remotas, pagamentos e motores externos, conforme as funções realmente habilitadas.

## Teste de ponta a ponta

| Etapa | Resultado exigido |
|---|---|
| Cadastro por e-mail | A recebe e confirma o link; consegue entrar e recuperar a senha. |
| Login Google | B entra pelo botão existente, sem ganhar papel administrativo. |
| Isolamento | A e B criam um projeto cada. Nenhum lê, lista ou altera dados e arquivos do outro. |
| Solicitação | A acha a opção no app e consegue solicitar pelo endereço web anunciado. B não pode solicitar em nome de A. Diferencie pedido recebido de exclusão concluída. |
| Execução | A equipe ou serviço autenticado remove os objetos de armazenamento sob a conta antes da conta Auth, quando aplicável, apaga/anonimiza conforme o inventário e trata sessões antigas. Nunca usa service_role no cliente, nem testa com clientes reais. |
| Confirmação | A não entra nem usa uma sessão antiga para ler dados; projeto e arquivo de A deixam de estar acessíveis; B segue intacto. Preservações legais, backups e dados locais seguem o procedimento declarado. |

Só atualizar as páginas de rascunho e o formulário da Play Console depois que houver canal verificável, evidência de teste e revisão do inventário. Guardar a evidência sem tokens, e-mails reais de clientes ou gravações.

Referências oficiais: [Supabase: dados de usuários](https://supabase.com/docs/guides/auth/managing-user-data), [Supabase: SMTP](https://supabase.com/docs/guides/auth/auth-smtp) e [Google Play: exclusão de conta](https://support.google.com/googleplay/android-developer/answer/13327111).
