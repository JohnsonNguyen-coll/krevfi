import asyncio
import json
import sys

try:
    import lighter
except (ImportError, OSError):
    print('{"error":"runtime"}')
    sys.exit(1)


async def main():
    data = json.load(sys.stdin)
    key_index = data["keyIndex"]
    client = lighter.SignerClient(
        data["host"], data["accountIndex"], {key_index: data["apiPrivateKey"]}
    )
    try:
        if data["action"] == "validate" and client.check_client():
            return {"error": "check"}
        token, error = client.create_auth_token_with_expiry(60, api_key_index=key_index)
        if error:
            return {"error": True}
        if data["action"] == "cancel":
            order = data["order"]
            tx_type, tx_info, _, error = client.sign_cancel_order(
                market_index=order["market"], order_index=order["index"],
                nonce=order["nonce"], api_key_index=key_index,
            )
            if error:
                return {"error": True}
            return {"token": token, "txType": tx_type, "txInfo": tx_info}
        if data["action"] != "sign":
            return {"token": token}
        order = data["order"]
        tx_type, tx_info, _, error = client.sign_create_order(
            market_index=order["market"],
            client_order_index=order["id"],
            base_amount=order["baseAmount"],
            price=order["price"],
            is_ask=order["sell"],
            order_type=client.ORDER_TYPE_LIMIT,
            time_in_force=(client.ORDER_TIME_IN_FORCE_POST_ONLY if order.get("postOnly")
                           else client.ORDER_TIME_IN_FORCE_IMMEDIATE_OR_CANCEL),
            reduce_only=order["reduceOnly"],
            order_expiry=order.get("expiry", client.DEFAULT_IOC_EXPIRY),
            nonce=order["nonce"],
            api_key_index=key_index,
        )
        if error:
            return {"error": True}
        return {"token": token, "txType": tx_type, "txInfo": tx_info}
    finally:
        await client.close()


try:
    print(json.dumps(asyncio.run(main())))
except Exception:
    # Never propagate exception text emitted by the SDK or native signer.
    print('{"error":true}')
