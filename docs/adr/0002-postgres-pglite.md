# ADR-0002：PostgreSQL + pgvector 為唯一資料來源；PGlite 作為零設定開發資料庫

- 狀態：採用

## 決策
同一套 SQL migration 在兩個 driver 上執行：正式環境 `pg`（PostgreSQL 16 + pgvector），開發與測試使用 PGlite（WASM、行程內、內建 pgvector）。不使用 ORM；資料存取以參數化 SQL 撰寫。

## 理由
測試不需外部服務即可跑完整 API（含向量查詢）；正式環境用成熟資料庫。

## 後果
PGlite 為單連線，交易以佇列序列化；嵌入式模式不適合多程序部署（文件已註明）。
