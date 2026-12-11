-- Docker entrypoint initialization for PostgreSQL
\getenv owner_db_password IBVAP_OWNER_DB_PASSWORD
\getenv api_db_password IBVAP_API_DB_PASSWORD
create role ibvap_owner login password :'owner_db_password' createrole;
create role ibvap_app;
create role ibvap_api login password :'api_db_password' in role ibvap_app;
grant all privileges on database ibvap to ibvap_owner;
