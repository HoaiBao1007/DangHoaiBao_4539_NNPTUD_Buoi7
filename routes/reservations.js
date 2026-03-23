var express = require('express');
var router = express.Router();
let mongoose = require('mongoose');
let { checkLogin } = require('../utils/authHandler');
let reservationModel = require('../schemas/reservations');
let cartModel = require('../schemas/carts');
let inventoryModel = require('../schemas/inventories');
let productModel = require('../schemas/products');

// GET all reservations của user hiện tại
// GET /reservations/
router.get('/', checkLogin, async function (req, res, next) {
    try {
        let reservations = await reservationModel.find({
            user: req.userId
        }).populate({
            path: 'items.product',
            select: 'title price images'
        });
        res.send(reservations);
    } catch (error) {
        next(error);
    }
});

// GET 1 reservation theo id (chỉ của user hiện tại)
// GET /reservations/:id
router.get('/:id', checkLogin, async function (req, res, next) {
    try {
        let reservation = await reservationModel.findOne({
            _id: req.params.id,
            user: req.userId
        }).populate({
            path: 'items.product',
            select: 'title price images'
        });
        if (!reservation) {
            return res.status(404).send({ message: 'Reservation không tồn tại' });
        }
        res.send(reservation);
    } catch (error) {
        res.status(404).send({ message: 'Reservation không tồn tại' });
    }
});

// POST tạo reservation từ toàn bộ giỏ hàng
// POST /reserveACart/
router.post('/reserveACart', checkLogin, async function (req, res, next) {
    let session = await mongoose.startSession();
    session.startTransaction();
    try {
        // Lấy giỏ hàng của user
        let cart = await cartModel.findOne({ user: req.userId }).session(session);
        if (!cart || cart.cartItems.length === 0) {
            await session.abortTransaction();
            session.endSession();
            return res.status(400).send({ message: 'Giỏ hàng trống' });
        }

        let reservationItems = [];
        let totalAmount = 0;

        for (let item of cart.cartItems) {
            // Kiểm tra tồn kho
            let inventory = await inventoryModel.findOne({ product: item.product }).session(session);
            if (!inventory) {
                await session.abortTransaction();
                session.endSession();
                return res.status(404).send({ message: `Không tìm thấy tồn kho cho sản phẩm ${item.product}` });
            }
            let available = inventory.stock - inventory.reserved;
            if (available < item.quantity) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).send({ message: `Sản phẩm ${item.product} không đủ hàng (còn ${available})` });
            }

            // Lấy thông tin sản phẩm
            let product = await productModel.findById(item.product).session(session);
            if (!product) {
                await session.abortTransaction();
                session.endSession();
                return res.status(404).send({ message: `Sản phẩm ${item.product} không tồn tại` });
            }

            let subtotal = product.price * item.quantity;
            totalAmount += subtotal;

            reservationItems.push({
                product: item.product,
                quantity: item.quantity,
                title: product.title,
                price: product.price,
                subtotal: subtotal
            });

            // Tăng số lượng reserved trong inventory
            inventory.reserved += item.quantity;
            await inventory.save({ session });
        }

        // Tạo reservation (hết hạn sau 30 phút)
        let expiredIn = new Date(Date.now() + 30 * 60 * 1000);
        let newReservation = new reservationModel({
            user: req.userId,
            items: reservationItems,
            amount: totalAmount,
            expiredIn: expiredIn
        });
        await newReservation.save({ session });

        await session.commitTransaction();
        session.endSession();
        res.send(newReservation);
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        next(error);
    }
});

// POST tạo reservation từ danh sách sản phẩm và số lượng
// POST /reserveItems/
// body: { items: [{ product: "id", quantity: 2 }, ...] }
router.post('/reserveItems', checkLogin, async function (req, res, next) {
    let session = await mongoose.startSession();
    session.startTransaction();
    try {
        let { items } = req.body;
        if (!items || items.length === 0) {
            await session.abortTransaction();
            session.endSession();
            return res.status(400).send({ message: 'Danh sách sản phẩm trống' });
        }

        let reservationItems = [];
        let totalAmount = 0;

        for (let item of items) {
            let { product: productId, quantity } = item;
            if (!productId || !quantity || quantity < 1) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).send({ message: 'Dữ liệu sản phẩm không hợp lệ' });
            }

            // Kiểm tra tồn kho
            let inventory = await inventoryModel.findOne({ product: productId }).session(session);
            if (!inventory) {
                await session.abortTransaction();
                session.endSession();
                return res.status(404).send({ message: `Không tìm thấy tồn kho cho sản phẩm ${productId}` });
            }
            let available = inventory.stock - inventory.reserved;
            if (available < quantity) {
                await session.abortTransaction();
                session.endSession();
                return res.status(400).send({ message: `Sản phẩm ${productId} không đủ hàng (còn ${available})` });
            }

            // Lấy thông tin sản phẩm
            let product = await productModel.findById(productId).session(session);
            if (!product || product.isDeleted) {
                await session.abortTransaction();
                session.endSession();
                return res.status(404).send({ message: `Sản phẩm ${productId} không tồn tại` });
            }

            let subtotal = product.price * quantity;
            totalAmount += subtotal;

            reservationItems.push({
                product: productId,
                quantity: quantity,
                title: product.title,
                price: product.price,
                subtotal: subtotal
            });

            // Tăng số lượng reserved trong inventory
            inventory.reserved += quantity;
            await inventory.save({ session });
        }

        // Tạo reservation (hết hạn sau 30 phút)
        let expiredIn = new Date(Date.now() + 30 * 60 * 1000);
        let newReservation = new reservationModel({
            user: req.userId,
            items: reservationItems,
            amount: totalAmount,
            expiredIn: expiredIn
        });
        await newReservation.save({ session });

        await session.commitTransaction();
        session.endSession();
        res.send(newReservation);
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        next(error);
    }
});

// POST hủy reservation
// POST /cancelReserve/:id
router.post('/cancelReserve/:id', checkLogin, async function (req, res, next) {
    let session = await mongoose.startSession();
    session.startTransaction();
    try {
        let reservation = await reservationModel.findOne({
            _id: req.params.id,
            user: req.userId
        }).session(session);

        if (!reservation) {
            await session.abortTransaction();
            session.endSession();
            return res.status(404).send({ message: 'Reservation không tồn tại' });
        }

        if (reservation.status !== 'actived') {
            await session.abortTransaction();
            session.endSession();
            return res.status(400).send({ message: `Không thể hủy reservation có trạng thái: ${reservation.status}` });
        }

        // Hoàn trả số lượng reserved về inventory
        for (let item of reservation.items) {
            let inventory = await inventoryModel.findOne({ product: item.product }).session(session);
            if (inventory) {
                inventory.reserved = Math.max(0, inventory.reserved - item.quantity);
                await inventory.save({ session });
            }
        }

        // Cập nhật trạng thái reservation thành cancelled
        reservation.status = 'cancelled';
        await reservation.save({ session });

        await session.commitTransaction();
        session.endSession();
        res.send(reservation);
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        next(error);
    }
});

module.exports = router;
