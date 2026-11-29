# Demo order service: requirements

This is the approved behaviour of the example service, revision r1. A StepWitness
plan cites these rules as its expected-result authority; the code is not the contract.

| Rule | Behaviour |
|---|---|
| R1 | `POST /orders` with `{"sku", "qty", "coupon"?}` creates an order and answers `201` with the order: `id`, `sku`, `qty`, `coupon`, `total`. |
| R2 | `total` is unit price × `qty`. Coupon `SAVE10` takes 10% off. Round to cents, half up. `total` is a decimal string such as `"3.58"`. |
| R3 | A created order reduces the product's stock by `qty`, and `GET /orders/{id}` returns the same order. |
| R4 | `qty` is a whole number from 1 to 10 inclusive. Anything else answers `400` `{"error": "INVALID_QTY"}`. |
| R5 | `qty` above the current stock answers `409` `{"error": "OUT_OF_STOCK", "available": <stock>}`. |
| R6 | An unknown coupon answers `400` `{"error": "INVALID_COUPON"}`. |
| R7 | Every rejected order (R4, R5, R6, unknown SKU) leaves stock unchanged and creates no order. |

Seed data on an empty data directory: `PEN` at `1.99` with stock 20, `BOOK` at
`12.50` with stock 3. Order IDs run `ORD-0001`, `ORD-0002`, … per data directory.
