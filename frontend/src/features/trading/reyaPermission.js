export const reyaChainId = 1729;
export const reyaOrdersGateway = '0xfc8c96be87da63cecddbf54abfa7b13ee8044739';

export function reyaPermissionTypedData(owner, signer, deadline) {
  return {
    domain: { name: 'Reya', version: '1', verifyingContract: reyaOrdersGateway },
    types: {
      ManagePermissionBySig: [
        { name: 'verifyingChainId', type: 'uint256' },
        { name: 'owner', type: 'address' },
        { name: 'target', type: 'address' },
        { name: 'permissionState', type: 'bool' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'ManagePermissionBySig',
    message: { verifyingChainId: BigInt(reyaChainId), owner, target: signer, permissionState: true, deadline: BigInt(deadline) },
  };
}
