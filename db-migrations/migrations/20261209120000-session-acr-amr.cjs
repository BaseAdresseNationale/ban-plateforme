'use strict'

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Nullable, so that the API of before this migration keeps inserting sessions until it is replaced.
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async transaction => {
      await queryInterface.sequelize.query(`
        ALTER TABLE ban.session
          ADD COLUMN "acr" VARCHAR(255) NULL,
          ADD COLUMN "amr" VARCHAR(255)[] NULL;
      `, {transaction})
    })
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async transaction => {
      await queryInterface.sequelize.query(`
        ALTER TABLE ban.session
          DROP COLUMN "acr",
          DROP COLUMN "amr";
      `, {transaction})
    })
  },
}
