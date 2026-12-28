<?php
/**
 * Removes the plugin's only option. Chats stay in Visionaries AI Studio.
 *
 * @package VisionariesAiAssistant
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;
delete_option( 'visionaries_ai_assistant' );
