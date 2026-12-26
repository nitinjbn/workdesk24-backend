require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { Product, ProductBrand, ProductCategory, sequelize } = require('../../src/models');
const controller = require('../../src/modules/master/controllers/product.controller').default;
const repository = require('../../src/modules/master/repositories/product.repository').default;
const migration = require('../../src/migrations/20261226130000-add-product-creator');

test.after(() => sequelize.close());

test('product creation endpoints persist the authenticated creator, not the client value', async (t) => {
  t.mock.method(repository, 'getCategories', async () => ({ data: [] }));
  t.mock.method(repository, 'getBrands', async () => ({ data: [] }));
  const saved = new Map();
  for (const model of [Product, ProductCategory, ProductBrand]) {
    t.mock.method(model, 'create', async (values) => {
      const instance = model.build({ ...values, id: 5 });
      saved.set(model, instance);
      return instance;
    });
  }
  const user = { id: '7', hostId: 41 };
  const cases = [
    ['createCategory', ProductCategory, { categoryName: 'Category' }],
    ['createBrand', ProductBrand, { brandName: 'Brand' }],
    ['createProduct', Product, { productName: 'Product', sellingPrice: 12, mrp: 15 }],
  ];
  for (const [action, model, body] of cases) {
    let response;
    await controller[action](
      { body: { hostId: 41, ...body, createdByUserId: 999 }, user,
        authContext: { isSupportSession: true, currentHostId: 41 } },
      { json(value) { response = value; } },
      (error) => { throw error; }
    );
    assert.equal(response.success, true);
    assert.equal(saved.get(model).getDataValue('createdByUserId'), 7);
    assert.equal(response.data.createdByUserId, 7);
  }
});

test('product creation endpoints reject missing or invalid authenticated users', async () => {
  for (const action of ['createCategory', 'createBrand', 'createProduct']) {
    for (const user of [undefined, { id: 0 }, { id: 'invalid' }]) {
      await assert.rejects(controller[action](
        { body: { hostId: 41 }, user },
        {},
        (error) => { throw error; }
      ), { code: 'AUTH_REQUIRED' });
    }
  }
});

test('product creator migration resumes after partial DDL and preserves existing columns', async () => {
  const tables = {
    wd_product_categories: {},
    wd_product_brands: { createdByUserId: { existing: true } },
    wd_products: {},
  };
  let interrupted = true;
  const queryInterface = {
    async describeTable(table) { return tables[table]; },
    async addColumn(table, name, definition) {
      if (table === 'wd_products' && interrupted) {
        interrupted = false;
        throw new Error('Interrupted DDL');
      }
      assert.equal(name, 'createdByUserId');
      assert.equal(definition.allowNull, true);
      assert.equal(definition.after, 'createdAt');
      assert.deepEqual(definition.references, { model: 'wd_users', key: 'id' });
      assert.equal(definition.onDelete, 'SET NULL');
      tables[table][name] = definition;
    },
  };
  await assert.rejects(migration.up(queryInterface), /Interrupted DDL/);
  await migration.up(queryInterface);
  await migration.up(queryInterface);
  assert.ok(tables.wd_product_categories.createdByUserId);
  assert.equal(tables.wd_product_brands.createdByUserId.existing, true);
  assert.ok(tables.wd_products.createdByUserId);
  await assert.rejects(migration.down(), /creator audit data/);
});
