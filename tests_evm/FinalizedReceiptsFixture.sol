// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;

import {Receipt, IFinalizedReceipts} from "contracts/PermissionlessSRACoordinator.sol";

/// @dev Fixed synthetic settlements and one unavailable read.
contract FinalizedReceiptsFixture is IFinalizedReceipts {
    error Unavailable();

    function settlement(uint256 q, bytes32 key) external pure returns (Receipt memory row) {
        if (key == keccak256("unavailable")) revert Unavailable();
        if (q == 1 && key == keccak256("zero gross")) {
            return Receipt(address(0x1001), address(0x1002), address(0x2001), 0);
        }
        if (q == 1 && key == keccak256("settled")) {
            return Receipt(address(0x1001), address(0x1002), address(0x2001), 123456);
        }
    }
}
